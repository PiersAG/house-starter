// @vitest-environment node
// Pricing options at the billing routes (app-business-core issue 379): what the
// checkout session carries with each option on and off, and the portal's change-plan
// page (upgrade and downgrade) with tiers on and off. OFF is enforced at the API (404),
// not only by hiding a button. Runs while this app sells a subscription; the routes are
// 404 otherwise (tests/unit/billing-csrf.test.ts covers that posture).

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PricingConfig, PricingSwitches } from "@/config/pricing";

const holder = vi.hoisted(() => ({
  switches: { tiers: false, yearly: false, promotionCodes: false, credits: false, regionalPricing: false, meteredUsage: false, creditTopUps: false } as PricingSwitches,
  config: {
    tiers: {
      solo: { label: "Solo", rank: 1, capabilities: [], limits: {}, includedCredits: 0 },
      team: { label: "Team", rank: 2, capabilities: [], limits: {}, includedCredits: 0 },
    },
    defaultTier: null,
    creditCosts: {},
    creditPeriod: "month",
    regions: { lower: ["IN"] },
    meters: {},
    creditPacks: {},
  } as PricingConfig,
  checkout: vi.fn<(params: Record<string, unknown>) => Promise<{ url: string }>>(async () => ({ url: "https://checkout.stripe.test/c/1" })),
  portal: vi.fn<(params: Record<string, unknown>) => Promise<{ url: string }>>(async () => ({ url: "https://billing.stripe.test/p/1" })),
  sub: { stripeCustomerId: "cus_owner", stripeSubscriptionId: "sub_owner" } as Record<string, string | null>,
}));

vi.mock("@/config/pricing", () => ({ pricingSwitches: holder.switches, pricingConfig: holder.config }));
vi.mock("@/config/billing", async (importOriginal) => {
  const real = (await importOriginal()) as typeof import("@/config/billing");
  return {
    ...real,
    billingConfig: {
      ...real.billingConfig,
      priceIds: {
        default: "price_default",
        "default.year": "price_default_year",
        solo: "price_solo",
        "solo.year": "price_solo_year",
        "solo.lower": "price_solo_lower",
        team: "price_team",
      },
    },
  };
});
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "user-owner", email: "o@example.com", sessionId: "s1" } }) }));
vi.mock("@/lib/catalog", () => ({ catalogDb: {}, getCatalogDb: () => ({}) }));
vi.mock("@/lib/csrf", () => ({ verifyCsrf: () => null }));
vi.mock("@/lib/billing/stripe", () => ({
  getStripe: () => ({
    checkout: { sessions: { create: holder.checkout } },
    billingPortal: { sessions: { create: holder.portal } },
  }),
}));
vi.mock("@/lib/billing/subscriptions", () => ({ getSubscriptionByUserId: async () => holder.sub }));
vi.mock("@/lib/session/guard", () => ({
  checkSensitiveAccess: async () => ({ decision: "allow", loginPath: "/login" }),
  accessMessage: () => null,
}));
vi.mock("@/lib/abuse/route-limit", () => ({ withRouteLimit: (_n: string, handler: unknown) => handler }));
vi.mock("@/lib/observability/with-request-log", () => ({ withRequestLog: (_r: string, handler: unknown) => handler }));

import { POST as checkoutPOST } from "@/app/api/billing/checkout/route";
import { POST as portalPOST } from "@/app/api/billing/portal/route";
import { isSubscriptionBillingActive } from "@/lib/billing/routes";

const active = isSubscriptionBillingActive();
const ORIGIN = "https://app.example.com";

function post(path: string, body?: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}/api/billing/${path}`, {
    method: "POST",
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

function sent(fn: typeof holder.checkout): Record<string, unknown> {
  return fn.mock.calls.at(-1)![0];
}

beforeEach(() => {
  Object.assign(holder.switches, { tiers: false, yearly: false, promotionCodes: false, credits: false, regionalPricing: false, meteredUsage: false, creditTopUps: false });
  holder.sub = { stripeCustomerId: "cus_owner", stripeSubscriptionId: "sub_owner" };
  holder.checkout.mockClear();
  holder.portal.mockClear();
});

describe.runIf(active)("checkout with the pricing options (issue 379)", () => {
  it("all off, no body: the default price, no promotion box — as before", async () => {
    const res = await checkoutPOST(post("checkout"));
    expect(res.status).toBe(200);
    const params = sent(holder.checkout);
    expect(params.line_items).toEqual([{ price: "price_default", quantity: 1 }]);
    expect(params).not.toHaveProperty("allow_promotion_codes");
  });

  it("all off: a tier or the yearly price is refused with 404, before any Stripe call", async () => {
    for (const body of [{ tier: "solo" }, { interval: "year" }]) {
      expect((await checkoutPOST(post("checkout", body))).status).toBe(404);
    }
    expect((await checkoutPOST(post("checkout", "not json"))).status).toBe(400);
    expect((await checkoutPOST(post("checkout", [1]))).status).toBe(400);
    expect(holder.checkout).not.toHaveBeenCalled();
  });

  it("only the plan fields are read: any other field, or a large body, is refused before Stripe (#448)", async () => {
    holder.switches.tiers = true;
    for (const body of [{ tier: "solo", priceId: "price_cheap" }, { tier: "solo", plan: "enterprise" }, { value: "x".repeat(2000) }]) {
      const res = await checkoutPOST(post("checkout", body));
      expect([400, 413]).toContain(res.status);
    }
    expect((await portalPOST(post("portal", { flow: "change_plan", subscription: "sub_someone_else" }))).status).toBe(400);
    expect(holder.checkout).not.toHaveBeenCalled();
    expect(holder.portal).not.toHaveBeenCalled();
  });

  it("yearly on: the yearly price", async () => {
    holder.switches.yearly = true;
    expect((await checkoutPOST(post("checkout", { interval: "year" }))).status).toBe(200);
    expect(sent(holder.checkout).line_items).toEqual([{ price: "price_default_year", quantity: 1 }]);
  });

  it("promotion codes on: Stripe's code box", async () => {
    holder.switches.promotionCodes = true;
    await checkoutPOST(post("checkout"));
    expect(sent(holder.checkout).allow_promotion_codes).toBe(true);
  });

  it("tiers on: the named tier's price; none named is refused", async () => {
    holder.switches.tiers = true;
    holder.switches.yearly = true;
    await checkoutPOST(post("checkout", { tier: "solo", interval: "year" }));
    expect(sent(holder.checkout).line_items).toEqual([{ price: "price_solo_year", quantity: 1 }]);
    expect((await checkoutPOST(post("checkout"))).status).toBe(400);
    expect((await checkoutPOST(post("checkout", { tier: "team", interval: "year" }))).status).toBe(404);
  });

  it("regional prices on: the visitor's country picks the region's price; off, it is ignored", async () => {
    holder.switches.tiers = true;
    await checkoutPOST(post("checkout", { tier: "solo" }, { "x-vercel-ip-country": "IN" }));
    expect(sent(holder.checkout).line_items).toEqual([{ price: "price_solo", quantity: 1 }]);
    holder.switches.regionalPricing = true;
    await checkoutPOST(post("checkout", { tier: "solo" }, { "x-vercel-ip-country": "IN" }));
    expect(sent(holder.checkout).line_items).toEqual([{ price: "price_solo_lower", quantity: 1 }]);
  });
});

describe.runIf(active)("upgrade and downgrade through the portal (issue 379)", () => {
  it("no body: the portal as before", async () => {
    expect((await portalPOST(post("portal"))).status).toBe(200);
    expect(sent(holder.portal)).not.toHaveProperty("flow_data");
  });

  it("tiers off: the change-plan page answers 404, with no Stripe call", async () => {
    expect((await portalPOST(post("portal", { flow: "change_plan" }))).status).toBe(404);
    expect(holder.portal).not.toHaveBeenCalled();
  });

  it("tiers on: Stripe's change-plan page for the account's subscription", async () => {
    holder.switches.tiers = true;
    expect((await portalPOST(post("portal", { flow: "change_plan" }))).status).toBe(200);
    expect(sent(holder.portal).flow_data).toEqual({
      type: "subscription_update",
      subscription_update: { subscription: "sub_owner" },
    });
  });

  it("tiers on, no subscription yet: 404 with a plain message; an unknown page is 400", async () => {
    holder.switches.tiers = true;
    holder.sub = { stripeCustomerId: "cus_owner", stripeSubscriptionId: null };
    const res = await portalPOST(post("portal", { flow: "change_plan" }));
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toContain("subscribe first");
    expect((await portalPOST(post("portal", { flow: "cancel_everything" }))).status).toBe(400);
    expect(holder.portal).not.toHaveBeenCalled();
  });
});
