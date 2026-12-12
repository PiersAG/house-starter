// Metered usage on real Stripe test mode (app-business-core issues 379 and 1416): the app's
// own meter call (lib/pricing/stripe-meter.ts) sends one usage event for a customer to a
// Stripe meter, on every run that has the template's test key, pull requests included.
// Installed with that call by the gate-locked change of #1416. The meter is found again by
// its event name on the next run; the customer is deleted at the end. Self-skips without a
// real test key, like the other suites here.

import { describe, expect, it } from "vitest";
import Stripe from "stripe";

const RAW_KEY = process.env.STRIPE_TEST_SECRET_KEY ?? "";
const REAL_KEY = /^sk_test_/.test(RAW_KEY) && !RAW_KEY.includes("ci-") && !RAW_KEY.toLowerCase().includes("dummy");
const EVENT_NAME = "house_starter_ci_units";

describe.skipIf(!REAL_KEY)("a usage event through the app's own meter call (#379, #1416)", () => {
  it("is accepted by Stripe for a customer and a meter", async () => {
    const raw = new Stripe(RAW_KEY);
    let found = false;
    for await (const m of raw.billing.meters.list({ status: "active", limit: 100 })) {
      if (m.event_name === EVENT_NAME) found = true;
    }
    if (!found) {
      await raw.billing.meters.create({
        display_name: "house-starter CI units",
        event_name: EVENT_NAME,
        default_aggregation: { formula: "sum" },
      });
    }
    const customer = await raw.customers.create({ name: "house-starter meter check", metadata: { house_starter_check: "meter" } });
    try {
      process.env.STRIPE_SECRET_KEY = RAW_KEY;
      const { __resetStripeForTests } = await import("@/lib/billing/stripe");
      __resetStripeForTests();
      const { sendMeterEvent } = await import("@/lib/pricing/stripe-meter");
      await expect(
        sendMeterEvent({
          eventName: EVENT_NAME,
          customerId: customer.id,
          value: 3,
          identifier: `hs-check-${Date.now()}`,
          timestamp: Math.floor(Date.now() / 1000),
        }),
      ).resolves.toBeUndefined();
      console.log("pricing meter check: a usage event was sent through the app's own call and accepted by Stripe");
    } finally {
      await raw.customers.del(customer.id);
    }
  });
});
