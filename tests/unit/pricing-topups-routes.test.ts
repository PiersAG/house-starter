// The billing routes' share of app-business-core issues 379, 786 and 1416: buying a pack of
// credits (/api/billing/credits, off by default and 404 while off), the subscription
// checkout's plan metadata (so the webhook knows the tier at once), its usage price with
// metered usage on, and the request key on both checkouts. Stripe is a fake.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PricingConfig, PricingSwitches } from "@/config/pricing";

const holder = vi.hoisted(() => ({
  switches: {} as PricingSwitches,
  config: {
    tiers: {},
    defaultTier: null,
    creditCosts: {},
    creditPeriod: "month",
    regions: {},
    meters: { "report.generated": "reports" },
    creditPacks: { small: { label: "100 credits", credits: 100 }, nopri: { label: "No price", credits: 5 } },
  } as PricingConfig,
  checkout: vi.fn<(params: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<{ url: string }>>(
    async () => ({ url: "https://checkout.stripe.test/c/1" }),
  ),
  sub: { stripeCustomerId: "cus_owner", stripeSubscriptionId: "sub_owner" } as Record<string, string | null> | undefined,
  csrf: null as Response | null,
}));

vi.mock("@/config/pricing", () => ({ pricingSwitches: holder.switches, pricingConfig: holder.config }));
vi.mock("@/config/billing", async (importOriginal) => {
  const real = (await importOriginal()) as typeof import("@/config/billing");
  return {
    ...real,
    billingConfig: {
      ...real.billingConfig,
      priceIds: { default: "price_default", metered: "price_usage", "credits.small": "price_small" },
    },
  };
});
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "user-owner", email: "o@example.com", sessionId: "s1" } }) }));
vi.mock("@/lib/catalog", () => ({ catalogDb: {}, getCatalogDb: () => ({}) }));
vi.mock("@/lib/csrf", () => ({ verifyCsrf: () => holder.csrf }));
vi.mock("@/lib/billing/stripe", () => ({ getStripe: () => ({ checkout: { sessions: { create: holder.checkout } } }) }));
vi.mock("@/lib/billing/subscriptions", () => ({ getSubscriptionByUserId: async () => holder.sub }));
vi.mock("@/lib/session/guard", () => ({
  checkSensitiveAccess: async () => ({ decision: "allow", loginPath: "/login" }),
  accessMessage: () => null,
}));
vi.mock("@/lib/abuse/route-limit", () => ({ withRouteLimit: (_n: string, handler: unknown) => handler }));
vi.mock("@/lib/observability/with-request-log", () => ({ withRequestLog: (_r: string, handler: unknown) => handler }));

import { POST as checkoutPOST } from "@/app/api/billing/checkout/route";
import { POST as creditsPOST } from "@/app/api/billing/credits/route";
import { isSubscriptionBillingActive } from "@/lib/billing/routes";

const active = isSubscriptionBillingActive();
const ORIGIN = "https://app.example.com";

function post(path: string, body?: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}/api/billing/${path}`, {
    method: "POST",
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const last = () => holder.checkout.mock.calls.at(-1)!;

beforeEach(() => {
  Object.assign(holder.switches, {
    tiers: false, yearly: false, promotionCodes: false, credits: false, regionalPricing: false, meteredUsage: false, creditTopUps: false,
  });
  holder.sub = { stripeCustomerId: "cus_owner", stripeSubscriptionId: "sub_owner" };
  holder.csrf = null;
  holder.checkout.mockClear();
});

describe.runIf(active)("the subscription checkout (issues 786 and 1416)", () => {
  it("writes the chosen price on the session and the account on the subscription", async () => {
    expect((await checkoutPOST(post("checkout"))).status).toBe(200);
    const [params] = last();
    expect(params.metadata).toMatchObject({ price_id: "price_default" });
    expect((params.subscription_data as { metadata: Record<string, string> }).metadata).toMatchObject({ user_id: "user-owner" });
  });

  it("sends Stripe a request key: the same button key twice gives the same key, so one payment page", async () => {
    await checkoutPOST(post("checkout", undefined, { "idempotency-key": "button-key-1" }));
    const first = last()[1];
    await checkoutPOST(post("checkout", undefined, { "idempotency-key": "button-key-1" }));
    expect(last()[1]).toEqual(first);
    expect(String(first?.idempotencyKey)).toMatch(/^checkout-[0-9a-f]{64}$/);
    await checkoutPOST(post("checkout", undefined, { "idempotency-key": "button-key-2" }));
    expect(last()[1]).not.toEqual(first);
    // a malformed key is refused before Stripe
    holder.checkout.mockClear();
    expect((await checkoutPOST(post("checkout", undefined, { "idempotency-key": "x" }))).status).toBe(400);
    expect(holder.checkout).not.toHaveBeenCalled();
  });

  it("metered usage OFF: one line; ON: the usage price is added, with no quantity", async () => {
    await checkoutPOST(post("checkout"));
    expect(last()[0].line_items).toEqual([{ price: "price_default", quantity: 1 }]);
    holder.switches.meteredUsage = true;
    await checkoutPOST(post("checkout"));
    expect(last()[0].line_items).toEqual([{ price: "price_default", quantity: 1 }, { price: "price_usage" }]);
  });
});

describe.runIf(active)("buying a pack of credits (issue 379)", () => {
  it("OFF (top-ups off, or credits off): 404 before any Stripe call", async () => {
    for (const on of [{}, { creditTopUps: true }, { credits: true }]) {
      Object.assign(holder.switches, { credits: false, creditTopUps: false }, on);
      expect((await creditsPOST(post("credits", { pack: "small" }))).status).toBe(404);
    }
    expect(holder.checkout).not.toHaveBeenCalled();
  });

  it("OFF: the request token is still checked first", async () => {
    holder.csrf = new Response(null, { status: 403 });
    expect((await creditsPOST(post("credits", { pack: "small" }))).status).toBe(403);
  });

  it("ON: a one-off payment for the pack's price, tagged so the webhook adds the credits", async () => {
    Object.assign(holder.switches, { credits: true, creditTopUps: true });
    const res = await creditsPOST(post("credits", { pack: "small" }, { "idempotency-key": "button-key-9" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://checkout.stripe.test/c/1" });
    const [params, opts] = last();
    expect(params).toMatchObject({
      mode: "payment",
      line_items: [{ price: "price_small", quantity: 1 }],
      customer: "cus_owner",
      client_reference_id: "user-owner",
      metadata: { kind: "credit_top_up", user_id: "user-owner", pack: "small", credits: "100" },
    });
    expect(params).not.toHaveProperty("customer_email");
    expect(String(opts?.idempotencyKey)).toMatch(/^checkout-[0-9a-f]{64}$/);
  });

  it("ON, no Stripe customer yet: Stripe makes one from the email", async () => {
    Object.assign(holder.switches, { credits: true, creditTopUps: true });
    holder.sub = undefined;
    await creditsPOST(post("credits", { pack: "small" }));
    expect(last()[0]).toMatchObject({ customer_email: "o@example.com", customer_creation: "always" });
  });

  it("ON: an unknown pack, a pack with no price, a price or credits from the browser, or no pack: refused before Stripe", async () => {
    Object.assign(holder.switches, { credits: true, creditTopUps: true });
    expect((await creditsPOST(post("credits", { pack: "huge" }))).status).toBe(404);
    expect((await creditsPOST(post("credits", { pack: "nopri" }))).status).toBe(404);
    expect((await creditsPOST(post("credits", { pack: "small", credits: 100000 }))).status).toBe(400);
    expect((await creditsPOST(post("credits", { pack: "small", priceId: "price_cheap" }))).status).toBe(400);
    expect((await creditsPOST(post("credits"))).status).toBe(400);
    expect(holder.checkout).not.toHaveBeenCalled();
  });
});
