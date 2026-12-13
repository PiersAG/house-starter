// @vitest-environment node
//
// A booking's hold lapsing IN THE WILD on real Stripe test mode (app-business-core issues 1462
// and 371; booking spec §7 acceptance 2, and acceptance 4's lapse after approval; operating
// contract rule 21: proof runs the real thing). The spec asks for this because the hold-expiry
// path is the kind that "looks wired but never ran": nothing here moves a clock or closes a
// page by hand — the run waits, in real time, past each hold, and Stripe closes the payment
// page on its own timer.
//
// It waits more than an hour, so it runs ONLY in a hand-started CI run with the
// `booking_lapse_proof` input (ci.yml step "Billing grace test-clock" sets BOOKING_LAPSE_PROOF);
// started that way, a missing real key or an unbuilt booking capability fails rather than skips.
//
// Through the app's own code (lib/booking/*, lib/payments/stripe-calls.ts), on the proof's
// platform-run test owner (tests/integration/proof-owner.ts):
//   1. a self-serve paid booking held for the hold window the settings give (booking.hold_minutes,
//      factory default 60) gets its payment page;
//   2. a request-only booking is approved by the owner with the approval payment window set to its
//      shortest (booking.approval_hold_hours = 1, the owner's own setting — the same code path as
//      the 24-hour default, which a CI job cannot wait out) and gets its payment page;
//   3. the run waits past both holds; Stripe must report each page `expired` by itself;
//   4. the app then shows each booking released (status "expired", nothing to pay), refuses to
//      open a page for it, and lets another client book the very same time.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";
import { builtCapabilities, enabledCapabilities } from "@/config/capabilities";
import { ensureProofOwner } from "./proof-owner";

const RAW_KEY = process.env.STRIPE_TEST_SECRET_KEY ?? "";
const REAL_KEY = /^sk_test_/.test(RAW_KEY) && !RAW_KEY.includes("ci-") && !RAW_KEY.toLowerCase().includes("dummy");
const PROOF = process.env.BOOKING_LAPSE_PROOF === "1";
const say = (line: string) => console.log(`booking lapse check: ${line}`);
const ZONE = "Europe/London";
const MIN = 60_000;
const H = 60 * MIN;
/** How long after a page's closing time Stripe is given to report it expired. */
const STRIPE_GRACE_MS = 20 * MIN;
const POLL_MS = 60_000;

const was = { booking: enabledCapabilities.booking, payments: enabledCapabilities.payments };

async function db(role: "catalog" | "tenant"): Promise<AppDatabase> {
  const client = createMigrationDatabase(":memory:");
  await runMigrations(client, { role });
  return drizzle(client) as AppDatabase;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.runIf(PROOF)("a booking's hold lapsing in the wild on real Stripe test mode (#1462, #371 acceptance 2 and 4)", () => {
  beforeAll(() => {
    enabledCapabilities.booking = true;
    enabledCapabilities.payments = true;
  });
  afterAll(() => {
    enabledCapabilities.booking = was.booking;
    enabledCapabilities.payments = was.payments;
  });

  it("started for the proof, it has what it needs", () => {
    // Fail loudly, never skip, when the run was started for this proof (rule 20).
    expect(REAL_KEY, "the hold-lapse proof needs the template's real Stripe test key (STRIPE_TEST_SECRET_KEY)").toBe(true);
    expect(builtCapabilities.booking, "booking's money calls are not built (config/capabilities.ts builtCapabilities.booking)").toBe(true);
  });

  it.runIf(REAL_KEY && builtCapabilities.booking)(
    "a held booking and an approved request, left unpaid past their holds: Stripe closes each page and the app releases each slot",
    async () => {
      const raw = new Stripe(RAW_KEY);
      const owner = await ensureProofOwner(raw, say);
      process.env.STRIPE_SECRET_KEY = RAW_KEY;
      const { stripeCalls } = await import("@/lib/payments/stripe-calls");
      const { bookingStripeCalls } = await import("@/lib/booking/stripe-calls");
      const { recordNewAccount, saveAccountFlags } = await import("@/lib/payments/accounts");
      const { getRequest } = await import("@/lib/payments/requests");
      const { tenantMeta, users } = await import("@/lib/schema");
      const { setOwnerValue } = await import("@/lib/settings/values");
      const { readPolicy } = await import("@/lib/booking/policy");
      const { getBooking, insertBooking, listServices, occupying } = await import("@/lib/booking/store");
      const { ownerAct, setup } = await import("@/lib/booking/owner");
      const { clientPay, clientView, openClientLink } = await import("@/lib/booking/client");
      const { openBookingPayment } = await import("@/lib/booking/payment");
      type Deps = import("@/lib/booking/types").BookingDeps;

      const tenantId = "t_lapse_check";
      const catalog = await db("catalog");
      const tenant = await db("tenant");
      await catalog.insert(users).values({ id: "u_owner", email: "owner@example.com", passwordHash: "x", tenantId }).run();
      await tenant.insert(tenantMeta).values({ id: "m_owner", tenantId, label: "Lapse Check" }).run();
      await recordNewAccount(catalog, tenantId, owner.id);
      await saveAccountFlags(catalog, owner.id, await stripeCalls.retrieveAccount(owner.id));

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
        mail: { toClient: async () => undefined, toOwner: async () => undefined, reminder: async () => undefined },
        paymentMethods: async () => ["card"],
        report: async (m, ctx) => void reports.push(`${m} ${JSON.stringify(ctx)}`),
      };

      // The owner's own setting: the shortest approval payment window the settings allow.
      await setOwnerValue(tenant, "booking.approval_hold_hours", 1);
      const policy = await readPolicy({ tenant, catalog });
      expect(policy.approvalHoldHours).toBe(1);
      say(`hold window ${policy.holdMinutes} min (settings), approval payment window ${policy.approvalHoldHours} h (owner setting)`);

      await setup(d, "add_service", { name: "Session", duration: "60", price: "15.00" }, ZONE);
      const session = (await listServices(tenant)).find((s) => s.name === "Session")!;
      const clientFor = async (name: string) => {
        const { link } = await setup(d, "add_client", { name, email: `${name.toLowerCase()}@example.com` }, ZONE);
        const opened = await openClientLink(catalog, async () => tenant, link!.split("/api/bookings/c/")[1]);
        if (!opened) throw new Error("the client's link did not open");
        return opened.client;
      };
      type Client = Awaited<ReturnType<typeof clientFor>>;
      const starts = Math.ceil((Date.now() + 7 * 24 * H) / H) * H;
      const place = async (client: Client, status: "held" | "requested", at: number, holdUntil: number | null) => {
        const made = await insertBooking(tenant, {
          ownerId: tenantId,
          serviceId: session.id,
          clientId: client.id,
          clientName: client.name,
          clientEmail: client.email,
          clientTimeZone: ZONE,
          starts: at,
          ends: at + H,
          busyFrom: at,
          busyTo: at + H,
          capacity: session.capacity,
          status,
          mode: status === "held" ? "self_serve" : "request_only",
          locationType: "fixed",
          locationDetail: null,
          holdUntil,
        });
        if (!("id" in made)) throw new Error(`the ${status} booking was refused`);
        return made.id;
      };
      const pageOf = async (bookingId: string) => {
        const b = (await getBooking(tenant, bookingId))!;
        const out = await openBookingPayment(d, b, "/api/bookings/c/check");
        expect(out.kind).toBe("checkout");
        const req = (await getRequest(tenant, (await getBooking(tenant, bookingId))!.paymentRequestId!))!;
        const s = await raw.checkout.sessions.retrieve(req.checkoutSessionId!, {}, { stripeAccount: owner.id });
        expect(s.status).toBe("open");
        expect(s.expires_at).toBe(Math.floor(b.holdUntil! / 1000));
        return { sessionId: s.id, holdUntil: b.holdUntil! };
      };

      // 1. Self-serve: held for the settings' hold window, as clientBook holds it.
      const alex = await clientFor("Alex");
      const heldId = await place(alex, "held", starts, Date.now() + policy.holdMinutes * MIN);
      const held = await pageOf(heldId);
      say(`a self-serve booking is held until ${new Date(held.holdUntil).toISOString()}; its payment page ${held.sessionId.slice(-8)} is open`);

      // 2. Request-only: requested, approved by the owner, held for the approval window.
      const blair = await clientFor("Blair");
      const askedId = await place(blair, "requested", starts + 2 * H, null);
      await ownerAct(d, askedId, "approve");
      expect((await getBooking(tenant, askedId))!.status).toBe("held");
      const approved = await pageOf(askedId);
      say(`a request was approved and is held until ${new Date(approved.holdUntil).toISOString()}; its payment page ${approved.sessionId.slice(-8)} is open`);

      // 3. Wait, in real time, past both holds; Stripe must close each page by itself.
      const lastHold = Math.max(held.holdUntil, approved.holdUntil);
      while (Date.now() < lastHold) {
        say(`waiting for the holds to lapse: ${Math.ceil((lastHold - Date.now()) / MIN)} min to go`);
        await sleep(Math.min(5 * MIN, Math.max(1_000, lastHold - Date.now())));
      }
      const deadline = lastHold + STRIPE_GRACE_MS;
      const statusOf = async (id: string) => (await raw.checkout.sessions.retrieve(id, {}, { stripeAccount: owner.id })).status;
      for (const [label, page] of [["self-serve", held], ["approved request", approved]] as const) {
        let status = await statusOf(page.sessionId);
        while (status !== "expired" && Date.now() < deadline) {
          await sleep(POLL_MS);
          status = await statusOf(page.sessionId);
        }
        expect(status, `Stripe did not close the ${label} booking's page within ${STRIPE_GRACE_MS / MIN} min of its closing time`).toBe(
          "expired",
        );
        say(
          `Stripe closed the ${label} booking's payment page by itself (status expired, read back ${Math.round((Date.now() - page.holdUntil) / 1000)} s after the hold ended)`,
        );
      }

      // 4. The app releases each slot: shown released, nothing to pay, and free for someone else.
      for (const [label, client, id, at, next] of [
        ["self-serve", alex, heldId, starts, "Casey"],
        ["approved request", blair, askedId, starts + 2 * H, "Drew"],
      ] as const) {
        const view = await clientView(d, client, session.id, Date.now());
        const mine = view.bookings.find((b) => b.id === id);
        expect(mine?.status).toBe("expired");
        expect(mine?.canPay).toBe(false);
        await expect(clientPay(d, client, id, "/api/bookings/c/check")).rejects.toThrow("no longer held");
        expect((await occupying(tenant, tenantId, at - H)).some((o) => o.busyFrom === at)).toBe(false);
        const other = await clientFor(next);
        const again = await place(other, "held", at, Date.now() + H);
        expect((await getBooking(tenant, again))!.status).toBe("held");
        say(`the ${label} booking shows released (expired, nothing to pay), no page opens for it, and another client took the same time`);
      }
      expect(reports).toEqual([]);
      say("PASSED: both holds lapsed in the wild — Stripe closed both payment pages and the app released both slots");
    },
    130 * MIN,
  );
});
