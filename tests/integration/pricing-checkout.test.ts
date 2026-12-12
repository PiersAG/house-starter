// The pricing options' checkouts on real Stripe test mode (app-business-core issues 379,
// 786 and 1416), through the app's own routes, on every run that has the template's test
// key, pull requests included — so a change in what Stripe accepts fails the pull request,
// not a customer's checkout:
//
//   • a subscription checkout with metered usage on: the plan's price and the usage price
//     (a metered price on a Stripe meter) in one session, the plan written on its metadata;
//   • buying a pack of credits: a one-off payment session;
//   • the request key: the same button key twice opens the same session, not two;
//   • local currency at checkout (issue 522, step 1): with regional prices on, a visitor from
//     the US pays the region's own price in US dollars, one from the UK the standard price in
//     pounds — a region's price is its own Stripe price in that region's currency.
//
// Everything it makes is found again by its lookup key or event name on the next run, so
// nothing piles up in the test account. Checkout sessions expire by themselves. Self-skips
// without a real test key, like the other suites here.

import { beforeAll, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";

const RAW_KEY = process.env.STRIPE_TEST_SECRET_KEY ?? "";
const REAL_KEY = /^sk_test_/.test(RAW_KEY) && !RAW_KEY.includes("ci-") && !RAW_KEY.toLowerCase().includes("dummy");
const say = (line: string) => console.log(`pricing checkout check: ${line}`);

const holder = vi.hoisted(() => ({
  priceIds: {} as Record<string, string>,
  switches: {
    tiers: false, yearly: false, promotionCodes: false, credits: true, regionalPricing: false, meteredUsage: true, creditTopUps: true,
  },
  config: {
    tiers: {},
    defaultTier: null,
    creditCosts: {},
    creditPeriod: "month",
    regions: {} as Record<string, readonly string[]>,
    meters: { "report.generated": "house_starter_ci_units" },
    creditPacks: { small: { label: "100 credits", credits: 100 } },
  },
}));

vi.mock("@/config/pricing", () => ({ pricingSwitches: holder.switches, pricingConfig: holder.config }));
vi.mock("@/config/billing", async (importOriginal) => {
  const real = (await importOriginal()) as typeof import("@/config/billing");
  return { ...real, billingConfig: { ...real.billingConfig, priceIds: holder.priceIds, appId: "house-starter-check" } };
});
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "user-check", email: "pricing-check@example.com", sessionId: "s1" } }) }));
vi.mock("@/lib/catalog", () => ({ catalogDb: {}, getCatalogDb: () => ({}) }));
vi.mock("@/lib/csrf", () => ({ verifyCsrf: () => null }));
vi.mock("@/lib/billing/subscriptions", () => ({ getSubscriptionByUserId: async () => undefined }));
vi.mock("@/lib/session/guard", () => ({
  checkSensitiveAccess: async () => ({ decision: "allow", loginPath: "/login" }),
  accessMessage: () => null,
}));
vi.mock("@/lib/abuse/route-limit", () => ({ withRouteLimit: (_n: string, handler: unknown) => handler }));
vi.mock("@/lib/observability/with-request-log", () => ({ withRequestLog: (_r: string, handler: unknown) => handler }));

const EVENT_NAME = "house_starter_ci_units";

async function priceByLookup(raw: Stripe, lookup: string, make: () => Promise<Stripe.Price>): Promise<string> {
  const found = await raw.prices.list({ lookup_keys: [lookup], limit: 1 });
  if (found.data[0]) return found.data[0].id;
  return (await make()).id;
}

async function meterId(raw: Stripe): Promise<string> {
  for await (const m of raw.billing.meters.list({ status: "active", limit: 100 })) {
    if (m.event_name === EVENT_NAME) return m.id;
  }
  const made = await raw.billing.meters.create({
    display_name: "house-starter CI units",
    event_name: EVENT_NAME,
    default_aggregation: { formula: "sum" },
  });
  return made.id;
}

function post(path: string, body: unknown, key: string, country?: string): Request {
  return new Request(`https://app.example.com/api/billing/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": key,
      ...(country ? { "x-vercel-ip-country": country } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe.skipIf(!REAL_KEY)("the pricing options' checkouts on real Stripe test mode (#379, #786, #1416)", () => {
  let raw: Stripe;

  beforeAll(async () => {
    raw = new Stripe(RAW_KEY);
    process.env.STRIPE_SECRET_KEY = RAW_KEY;
    const { __resetStripeForTests } = await import("@/lib/billing/stripe");
    __resetStripeForTests();
    // A product with our own id, so it is found again on every run.
    const product = await raw.products.retrieve("hs_check_pricing").then(
      (p) => p.id,
      async () => (await raw.products.create({ id: "hs_check_pricing", name: "house-starter pricing check" })).id,
    );
    const meter = await meterId(raw);
    holder.priceIds.default = await priceByLookup(raw, "hs_check_plan", () =>
      raw.prices.create({ product, currency: "gbp", unit_amount: 2000, recurring: { interval: "month" }, lookup_key: "hs_check_plan" }),
    );
    holder.priceIds.metered = await priceByLookup(raw, "hs_check_usage", () =>
      raw.prices.create({
        product,
        currency: "gbp",
        unit_amount: 5,
        recurring: { interval: "month", usage_type: "metered", meter },
        lookup_key: "hs_check_usage",
      }),
    );
    holder.priceIds["credits.small"] = await priceByLookup(raw, "hs_check_credits_small", () =>
      raw.prices.create({ product, currency: "gbp", unit_amount: 1000, lookup_key: "hs_check_credits_small" }),
    );
    // The US region's own price, in US dollars (issue 522).
    holder.priceIds["default.us"] = await priceByLookup(raw, "hs_check_plan_usd", () =>
      raw.prices.create({ product, currency: "usd", unit_amount: 2500, recurring: { interval: "month" }, lookup_key: "hs_check_plan_usd" }),
    );
    say(`prices ready (plan, usage on meter ${EVENT_NAME}, one credit pack, the plan in US dollars)`);
  });

  it("a subscription with the plan's price and the usage price, the plan on its metadata, once per request key", async () => {
    const { POST } = await import("@/app/api/billing/checkout/route");
    const key = `check-${Date.now()}`;
    const res = await POST(post("checkout", {}, key));
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const again = (await (await POST(post("checkout", {}, key))).json()) as { url: string };
    expect(again.url).toBe(url);
    const sessions = await raw.checkout.sessions.list({ limit: 5, expand: ["data.line_items"] });
    const session = sessions.data.find((s) => s.url === url);
    expect(session?.metadata).toMatchObject({ price_id: holder.priceIds.default, app_id: "house-starter-check" });
    expect(session?.line_items?.data.map((l) => l.price?.id).sort()).toEqual([holder.priceIds.default, holder.priceIds.metered].sort());
    say("subscription checkout with the usage price made, and the same request key gave the same page");
  });

  it("local currency: a US visitor pays the US region's price in dollars, a UK visitor pounds (#522)", async () => {
    const { POST } = await import("@/app/api/billing/checkout/route");
    const before = { regional: holder.switches.regionalPricing, metered: holder.switches.meteredUsage, regions: holder.config.regions };
    // One currency per subscription: the usage price (pounds) stays out of this check.
    holder.switches.regionalPricing = true;
    holder.switches.meteredUsage = false;
    holder.config.regions = { us: ["US"] };
    try {
      const sessionFor = async (country: string) => {
        const res = await POST(post("checkout", {}, `check-local-${country}-${Date.now()}`, country));
        expect(res.status).toBe(200);
        const { url } = (await res.json()) as { url: string };
        const sessions = await raw.checkout.sessions.list({ limit: 5, expand: ["data.line_items"] });
        const found = sessions.data.find((x) => x.url === url);
        expect(found).toBeDefined();
        return found!;
      };
      const us = await sessionFor("US");
      expect(us.currency).toBe("usd");
      expect(us.line_items?.data.map((l) => l.price?.id)).toEqual([holder.priceIds["default.us"]]);
      const gb = await sessionFor("GB");
      expect(gb.currency).toBe("gbp");
      expect(gb.line_items?.data.map((l) => l.price?.id)).toEqual([holder.priceIds.default]);
      say("a US visitor's checkout is in usd at the US price, a UK visitor's in gbp at the standard price");
    } finally {
      holder.switches.regionalPricing = before.regional;
      holder.switches.meteredUsage = before.metered;
      holder.config.regions = before.regions;
    }
  });

  it("a pack of credits: a one-off payment session tagged for the webhook, once per request key", async () => {
    const { POST } = await import("@/app/api/billing/credits/route");
    const key = `check-credits-${Date.now()}`;
    const res = await POST(post("credits", { pack: "small" }, key));
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    const again = (await (await POST(post("credits", { pack: "small" }, key))).json()) as { url: string };
    expect(again.url).toBe(url);
    const sessions = await raw.checkout.sessions.list({ limit: 5 });
    const session = sessions.data.find((s) => s.url === url);
    expect(session?.mode).toBe("payment");
    expect(session?.metadata).toMatchObject({ kind: "credit_top_up", user_id: "user-check", pack: "small", credits: "100" });
    say("credit pack checkout made, and the same request key gave the same page");
  });
});
