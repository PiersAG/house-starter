// @vitest-environment node
//
// Booking's money paths against REAL Stripe test mode (app-business-core issue 371; booking spec
// §7 acceptance 3, 4 (request → approve → pay → confirm), 5 and 6; operating contract rule 21:
// proof runs the real thing). Runs on EVERY CI run that has the template's real Stripe test key,
// pull requests included (ci.yml step "Billing grace test-clock", `npm run test:integration`), once
// booking's refund call is installed (`builtCapabilities.booking`; until then the call is a
// placeholder that refuses, lib/booking/stripe-calls.ts, and this file has nothing to run).
//
// Everything goes through the app's own code — the payment page (lib/booking/payment.ts →
// lib/payments/stripe-calls.ts), client payments' Connect notice handler (lib/payments/webhook.ts)
// confirming the booking, the client's and the owner's cancels (lib/booking/client.ts,
// lib/booking/owner.ts) and booking's own refund call (lib/booking/stripe-calls.ts) — on the
// proof's platform-run test owner (tests/integration/proof-owner.ts). The client's payment is a
// real test card payment on the owner's account; every refund is read back from Stripe. Pages
// left open are closed, so nothing is left behind but settled test payments and their refunds.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";
import { builtCapabilities, enabledCapabilities } from "@/config/capabilities";
import { ensureProofOwner, waitForBreakdown } from "./proof-owner";

const RAW_KEY = process.env.STRIPE_TEST_SECRET_KEY ?? "";
const REAL_KEY = /^sk_test_/.test(RAW_KEY) && !RAW_KEY.includes("ci-") && !RAW_KEY.toLowerCase().includes("dummy");
const say = (line: string) => console.log(`booking refund check: ${line}`);
const ZONE = "Europe/London";
const H = 3_600_000;
const was = { booking: enabledCapabilities.booking, payments: enabledCapabilities.payments };

async function db(role: "catalog" | "tenant"): Promise<AppDatabase> {
  const client = createMigrationDatabase(":memory:");
  await runMigrations(client, { role });
  return drizzle(client) as AppDatabase;
}

describe.skipIf(!REAL_KEY || !builtCapabilities.booking)("booking's payments and refunds on real Stripe test mode, on every run with the key (#371)", () => {
  beforeAll(() => {
    enabledCapabilities.booking = true;
    enabledCapabilities.payments = true;
  });
  afterAll(() => {
    enabledCapabilities.booking = was.booking;
    enabledCapabilities.payments = was.payments;
  });

  it("pays, confirms, cancels with a refund that lands, approves a request, and refunds every seat of a cancelled class", async () => {
    const raw = new Stripe(RAW_KEY);
    const owner = await ensureProofOwner(raw, say);
    process.env.STRIPE_SECRET_KEY = RAW_KEY;
    const { stripeCalls } = await import("@/lib/payments/stripe-calls");
    const { bookingStripeCalls } = await import("@/lib/booking/stripe-calls");
    const { recordNewAccount, saveAccountFlags } = await import("@/lib/payments/accounts");
    const { getRequest } = await import("@/lib/payments/requests");
    const { handleConnectEvent } = await import("@/lib/payments/webhook");
    const { tenantMeta, users } = await import("@/lib/schema");
    const { getBooking, insertBooking, listServices } = await import("@/lib/booking/store");
    const { ownerAct, setup } = await import("@/lib/booking/owner");
    const { clientCancel, openClientLink } = await import("@/lib/booking/client");
    const { bookingPaid, openBookingPayment } = await import("@/lib/booking/payment");
    type Deps = import("@/lib/booking/types").BookingDeps;
    type Data = import("@/lib/email/templates/booking").BookingEmailData;

    const tenantId = "t_refund_check";
    const catalog = await db("catalog");
    const tenant = await db("tenant");
    await catalog.insert(users).values({ id: "u_owner", email: "owner@example.com", passwordHash: "x", tenantId }).run();
    await tenant.insert(tenantMeta).values({ id: "m_owner", tenantId, label: "Refund Check" }).run();
    await recordNewAccount(catalog, tenantId, owner.id);
    await saveAccountFlags(catalog, owner.id, await stripeCalls.retrieveAccount(owner.id));
    const currency = (owner.default_currency ?? "gbp").toUpperCase();

    const mail: { to: string; who: "client" | "owner"; data: Data }[] = [];
    const reports: string[] = [];
    const d: Deps = {
      catalog,
      tenant,
      tenantId,
      origin: "https://example.com",
      appName: "house-starter check",
      appId: "house-starter-check",
      payments: stripeCalls,
      stripe: bookingStripeCalls,
      mail: {
        toClient: async (to, data) => void mail.push({ to, who: "client", data }),
        toOwner: async (to, data) => void mail.push({ to, who: "owner", data }),
        reminder: async () => undefined,
      },
      paymentMethods: async () => ["card"],
      report: async (m, ctx) => void reports.push(`${m} ${JSON.stringify(ctx)}`),
    };

    await setup(d, "add_service", { name: "Session", duration: "60", price: "15.00" }, ZONE);
    await setup(d, "add_service", { name: "Class", duration: "60", price: "8.00", capacity: "2" }, ZONE);
    const services = Object.fromEntries((await listServices(tenant)).map((s) => [s.name, s]));
    const clientFor = async (name: string) => {
      const { link } = await setup(d, "add_client", { name, email: `${name.toLowerCase()}@example.com` }, ZONE);
      const opened = await openClientLink(catalog, async () => tenant, link!.split("/api/bookings/c/")[1]);
      if (!opened) throw new Error("the client's link did not open");
      return opened.client;
    };

    // A week out, on the hour: well outside the cancellation cutoff.
    const starts = Math.ceil((Date.now() + 7 * 24 * H) / H) * H;
    const place = async (
      serviceName: "Session" | "Class",
      client: Awaited<ReturnType<typeof clientFor>>,
      status: "held" | "requested",
      at = starts,
    ): Promise<string> => {
      const s = services[serviceName];
      const made = await insertBooking(tenant, {
        ownerId: tenantId,
        serviceId: s.id,
        clientId: client.id,
        clientName: client.name,
        clientEmail: client.email,
        clientTimeZone: ZONE,
        starts: at,
        ends: at + H,
        busyFrom: at,
        busyTo: at + H,
        capacity: s.capacity,
        status,
        mode: status === "held" ? "self_serve" : "request_only",
        locationType: "fixed",
        locationDetail: null,
        holdUntil: status === "held" ? Date.now() + H : null,
      });
      if (!("id" in made)) throw new Error(`the ${serviceName} booking was refused`);
      return made.id;
    };

    const pages: string[] = [];
    /** The client pays on the owner's account; Stripe's notice reaches client payments' handler. */
    const pay = async (bookingId: string): Promise<string> => {
      const out = await openBookingPayment(d, (await getBooking(tenant, bookingId))!, "/api/bookings/c/check");
      expect(out.kind).toBe("checkout");
      const req = (await getRequest(tenant, (await getBooking(tenant, bookingId))!.paymentRequestId!))!;
      pages.push(req.checkoutSessionId!);
      const pi = await raw.paymentIntents.create(
        {
          amount: req.amount,
          currency: currency.toLowerCase(),
          payment_method: "pm_card_visa",
          confirm: true,
          automatic_payment_methods: { enabled: true, allow_redirects: "never" },
          metadata: { tenant_id: tenantId, request_id: req.id },
        },
        { stripeAccount: owner.id },
      );
      expect(pi.status).toBe("succeeded");
      expect((await waitForBreakdown(() => stripeCalls.paymentBreakdown(owner.id, pi.id))).breakdown).not.toBeNull();
      const outcome = await handleConnectEvent(
        {
          catalog,
          openTenant: async () => tenant,
          stripe: stripeCalls,
          report: async (m) => void reports.push(m),
          onPaid: (_t, _db, paid) => bookingPaid(d, paid),
        },
        {
          id: `evt_refund_check_${pi.id}`,
          type: "checkout.session.completed",
          account: owner.id,
          created: Math.floor(Date.now() / 1000),
          data: { object: { id: req.checkoutSessionId, payment_status: "paid", payment_intent: pi.id, metadata: { tenant_id: tenantId, request_id: req.id } } },
        },
      );
      expect(outcome).toBe("applied");
      expect((await getBooking(tenant, bookingId))!.status).toBe("confirmed");
      return pi.id;
    };
    /** The refund Stripe holds for a payment, read back on the owner's account. */
    const refundsOf = async (pi: string) => (await raw.refunds.list({ payment_intent: pi, limit: 10 }, { stripeAccount: owner.id })).data;
    const expectRefunded = async (bookingId: string, pi: string, amount: number) => {
      expect((await getBooking(tenant, bookingId))!.refund).toBe("refunded");
      const found = await refundsOf(pi);
      expect(found).toHaveLength(1);
      expect(found[0].amount).toBe(amount);
      expect(["succeeded", "pending"]).toContain(found[0].status);
      expect(found[0].metadata).toMatchObject({ app_id: "house-starter-check", booking_id: bookingId });
      return found[0];
    };

    try {
      // Acceptance 3 and 5: paid → confirmed; cancelled outside the cutoff → paid back in full.
      const alex = await clientFor("Alex");
      const first = await place("Session", alex, "held");
      const firstPi = await pay(first);
      say(`a held booking was paid with a test card on the owner …${owner.id.slice(-6)} and confirmed by the notice`);
      expect(await clientCancel(d, alex, first)).toBe("Cancelled. Your payment is being paid back.");
      const refund = await expectRefunded(first, firstPi, 1500);
      say(`the client cancelled outside the cutoff: refund ${refund.id} for ${refund.amount} ${refund.currency} landed (${refund.status})`);
      // Asking again for the same booking makes no second refund (one refund per booking).
      await bookingStripeCalls.refund(owner.id, firstPi, { app_id: "house-starter-check", booking_id: first });
      expect(await refundsOf(firstPi)).toHaveLength(1);
      say("asking again for the same booking's refund made no second refund");

      // Acceptance 4: request → approve → pay → confirmed.
      const blair = await clientFor("Blair");
      const asked = await place("Session", blair, "requested", starts + 2 * H);
      await ownerAct(d, asked, "approve");
      expect((await getBooking(tenant, asked))!.status).toBe("held");
      await pay(asked);
      say("a request was approved by the owner, then paid and confirmed");

      // Acceptance 6: the owner cancels a class session → every seat paid back, every attendee told.
      const seats = [await clientFor("Casey"), await clientFor("Drew")];
      const seatIds: string[] = [];
      const seatPis: string[] = [];
      for (const c of seats) {
        const id = await place("Class", c, "held", starts + 4 * H);
        seatIds.push(id);
        seatPis.push(await pay(id));
      }
      mail.length = 0;
      await ownerAct(d, seatIds[0], "cancel_session");
      for (let i = 0; i < seatIds.length; i++) {
        expect((await getBooking(tenant, seatIds[i]))!.status).toBe("cancelled");
        await expectRefunded(seatIds[i], seatPis[i], 800);
      }
      const told = mail.filter((m) => m.who === "client" && m.data.event === "cancelled").map((m) => m.to).sort();
      expect(told).toEqual(["casey@example.com", "drew@example.com"]);
      say(`the owner cancelled a class session: both seats refunded on Stripe and both attendees told`);

      expect(reports).toEqual([]);
      say("passed");
    } finally {
      for (const id of pages) {
        const s = await raw.checkout.sessions.retrieve(id, {}, { stripeAccount: owner.id });
        if (s.status === "open") await raw.checkout.sessions.expire(id, {}, { stripeAccount: owner.id });
      }
    }
  }, 300_000); // a new test owner may take Stripe up to three minutes to check (proof-owner.ts)
});
