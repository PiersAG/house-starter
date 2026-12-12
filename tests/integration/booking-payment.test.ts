// Booking's payment page against REAL Stripe test mode (app-business-core issue 371; booking spec
// B2, B3; operating contract rule 21: proof runs the real thing). Runs on EVERY CI run that has
// the template's real Stripe test key, pull requests included (ci.yml step "Billing grace
// test-clock", `npm run test:integration`), so a change in what Stripe accepts for a booking's
// page shows on the pull request.
//
// Through the app's own code (lib/booking/payment.ts → lib/payments/stripe-calls.ts), on the
// proof's platform-run test owner (tests/integration/proof-owner.ts): a held booking of a paid
// service gets its payment request, its product and price on the owner's account, and a hosted
// payment page that Stripe closes exactly when the hold ends — read back from Stripe. The page is
// then closed, so nothing is left open.

import { describe, expect, it } from "vitest";
import Stripe from "stripe";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";
import { ensureProofOwner } from "./proof-owner";

const RAW_KEY = process.env.STRIPE_TEST_SECRET_KEY ?? "";
const REAL_KEY = /^sk_test_/.test(RAW_KEY) && !RAW_KEY.includes("ci-") && !RAW_KEY.toLowerCase().includes("dummy");
const say = (line: string) => console.log(`booking check: ${line}`);

async function db(role: "catalog" | "tenant"): Promise<AppDatabase> {
  const client = createMigrationDatabase(":memory:");
  await runMigrations(client, { role });
  return drizzle(client) as AppDatabase;
}

describe.skipIf(!REAL_KEY)("a booking's payment page on real Stripe test mode, on every run with the key (#371)", () => {
  it("closes when the slot's hold ends, on the owner's account, for the booking's own payment request", async () => {
    const raw = new Stripe(RAW_KEY);
    const owner = await ensureProofOwner(raw, say);
    process.env.STRIPE_SECRET_KEY = RAW_KEY;
    const { stripeCalls } = await import("@/lib/payments/stripe-calls");
    const { recordNewAccount, saveAccountFlags } = await import("@/lib/payments/accounts");
    const { addService, getBooking, insertBooking } = await import("@/lib/booking/store");
    const { openBookingPayment } = await import("@/lib/booking/payment");
    const { getRequest } = await import("@/lib/payments/requests");

    const catalog = await db("catalog");
    const tenant = await db("tenant");
    await recordNewAccount(catalog, "t_check", owner.id);
    await saveAccountFlags(catalog, owner.id, { chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true, disabledReason: null });
    const currency = (owner.default_currency ?? "gbp").toUpperCase();
    const serviceId = await addService(tenant, { name: "Booking check session", durationMin: 60, price: 1500, currency, capacity: 1 });
    const now = Date.now();
    const holdUntil = now + 60 * 60_000;
    const starts = now + 7 * 86_400_000;
    const made = await insertBooking(tenant, {
      ownerId: "t_check",
      serviceId,
      clientId: null,
      clientName: "Booking Check",
      clientEmail: null,
      clientTimeZone: "Europe/London",
      starts,
      ends: starts + 3_600_000,
      busyFrom: starts,
      busyTo: starts + 3_600_000,
      capacity: 1,
      status: "held",
      mode: "self_serve",
      locationType: "fixed",
      locationDetail: null,
      holdUntil,
    });
    if (!("id" in made)) throw new Error("the booking was refused");
    const booking = (await getBooking(tenant, made.id))!;

    const out = await openBookingPayment(
      {
        catalog,
        tenant,
        tenantId: "t_check",
        origin: "https://example.com",
        appName: "house-starter check",
        appId: "house-starter-check",
        payments: stripeCalls,
        stripe: { refund: async () => ({ id: "unused" }) },
        mail: { toClient: async () => undefined, toOwner: async () => undefined, reminder: async () => undefined },
        paymentMethods: async () => ["card"],
        report: async (m) => {
          throw new Error(m);
        },
        now: () => now,
      },
      booking,
      "/api/bookings/c/check",
    );
    expect(out.kind).toBe("checkout");
    const req = (await getRequest(tenant, (await getBooking(tenant, made.id))!.paymentRequestId!))!;
    const session = await raw.checkout.sessions.retrieve(req.checkoutSessionId!, { expand: ["line_items"] }, { stripeAccount: owner.id });
    try {
      expect(session.expires_at).toBe(Math.floor(holdUntil / 1000));
      expect(session.mode).toBe("payment");
      expect(session.metadata?.request_id).toBe(req.id);
      expect(session.amount_total).toBe(1500);
      expect(session.url).toBe((out as { url: string }).url);
      say(
        `a held booking's payment page was made on real Stripe through the app's own code, on the test owner …${owner.id.slice(-6)}: ` +
          `it closes at the hold's end (${new Date(holdUntil).toISOString()}), amount ${session.amount_total} ${session.currency}`,
      );
    } finally {
      await raw.checkout.sessions.expire(session.id, {}, { stripeAccount: owner.id });
    }
  }, 300_000);
});
