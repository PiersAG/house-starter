// @vitest-environment node
// Pricing options, the remainder (app-business-core issues 379 and 1416): metered usage
// reported to Stripe through the queue, credit top-ups kept until spent, the plan a
// cancelled subscription keeps (none), and the request key on a checkout. Each option on
// and off. The Stripe call itself is a fake here; its real run is
// tests/integration/pricing-stripe.test.ts.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import { createUser, type AppDatabase } from "@/lib/users";
import { upsertSubscriptionByUserId } from "@/lib/billing/subscriptions";
import { billableEvents } from "@/lib/schema";
import type { PricingConfig, PricingSwitches } from "@/config/pricing";
import {
  checkoutLineItems,
  chooseCreditPack,
  creditPackOffers,
  meteredPriceIds,
  missingPrices,
  planPriceId,
  pricingProblems,
  type PricingContext,
} from "@/lib/pricing/options";
import { accountTier, creditBalance, usageRefusal } from "@/lib/pricing/entitlements";
import { boughtCredits, recordCreditPurchase, spendBoughtCredits } from "@/lib/pricing/credits";
import { recordUsage } from "@/lib/pricing/usage";
import { METER_JOB_KIND, runMeterJob } from "@/lib/pricing/metering";
import { checkoutRequestKey } from "@/lib/pricing/request-key";
import { CREDIT_TOP_UP, topUpFrom } from "@/lib/pricing/top-up";
import { PermanentJobError } from "@/lib/jobs/registry";
import { jobKind } from "@/lib/jobs/registry";
import "@/lib/jobs/kinds";

const OFF: PricingSwitches = {
  tiers: false, yearly: false, promotionCodes: false, credits: false, regionalPricing: false, meteredUsage: false, creditTopUps: false,
};
const CONFIG: PricingConfig = {
  tiers: {
    solo: { label: "Solo", rank: 1, capabilities: ["comms"], limits: {}, includedCredits: 10 },
    team: { label: "Team", rank: 2, capabilities: ["comms", "payments"], limits: {}, includedCredits: 40 },
  },
  defaultTier: null,
  creditCosts: { "report.generated": 4 },
  creditPeriod: "month",
  regions: {},
  meters: { "report.generated": "reports" },
  creditPacks: { small: { label: "100 credits", credits: 100 }, big: { label: "500 credits", credits: 500 } },
};
const PRICES = {
  default: "price_default",
  "default.year": "price_default_year",
  solo: "price_solo",
  team: "price_team",
  metered: "price_usage",
  "metered.year": "price_usage_year",
  "credits.small": "price_small",
};
const ACTIONS = ["report.generated"];
const ctx = (on: Partial<PricingSwitches> = {}, priceIds: Record<string, string> = PRICES): PricingContext => ({
  switches: { ...OFF, ...on },
  config: CONFIG,
  priceIds,
});

const NOW = new Date("2026-12-12T10:00:00Z");
let db: AppDatabase;

beforeEach(async () => {
  const client = createMigrationDatabase(":memory:");
  await runMigrations(client);
  db = drizzle(client) as AppDatabase;
});

async function account(email: string, sub?: { priceId: string; status: string; customer?: string }): Promise<string> {
  const id = (await createUser(db, { email, passwordHash: "hash" })).id;
  if (sub) {
    await upsertSubscriptionByUserId(db, {
      userId: id,
      status: sub.status,
      priceId: sub.priceId,
      stripeCustomerId: sub.customer ?? null,
      stripeSubscriptionId: `sub_${email}`,
    });
  }
  return id;
}

describe("metered usage: the checkout's line items", () => {
  it("OFF: only the plan's price", () => {
    expect(checkoutLineItems("price_solo", "month", ctx())).toEqual({ ok: true, items: [{ price: "price_solo", quantity: 1 }] });
  });

  it("ON: the usage price for the same interval, with no quantity (Stripe counts it)", () => {
    expect(checkoutLineItems("price_solo", "month", ctx({ meteredUsage: true }))).toEqual({
      ok: true,
      items: [{ price: "price_solo", quantity: 1 }, { price: "price_usage" }],
    });
    expect(checkoutLineItems("price_default_year", "year", ctx({ meteredUsage: true, yearly: true }))).toEqual({
      ok: true,
      items: [{ price: "price_default_year", quantity: 1 }, { price: "price_usage_year" }],
    });
  });

  it("ON with no meter listed: nothing is reported, so no usage price is needed", () => {
    const noMeters: PricingContext = { switches: { ...OFF, meteredUsage: true }, config: { ...CONFIG, meters: {} }, priceIds: { solo: "price_solo" } };
    expect(checkoutLineItems("price_solo", "month", noMeters)).toEqual({ ok: true, items: [{ price: "price_solo", quantity: 1 }] });
    expect(missingPrices(noMeters)).not.toContain("metered");
  });

  it("ON with no usage price: the checkout is refused, never a subscription that would not charge for usage", () => {
    expect(checkoutLineItems("price_solo", "month", ctx({ meteredUsage: true }, { solo: "price_solo" }))).toMatchObject({ ok: false, status: 404 });
  });

  it("the usage prices are known, so the webhook never takes one for the plan", () => {
    const usage = meteredPriceIds(ctx());
    expect([...usage].sort()).toEqual(["price_usage", "price_usage_year"]);
    expect(planPriceId([{ price: { id: "price_usage" } }, { price: { id: "price_solo" } }], usage)).toBe("price_solo");
    expect(planPriceId([{ price: { id: "price_solo" } }], usage)).toBe("price_solo");
    expect(planPriceId([], usage)).toBeNull();
    expect(planPriceId(undefined, usage)).toBeNull();
  });
});

describe("credit top-ups: which pack", () => {
  it("OFF (or credits off): every pack is refused with 404 and none is offered", () => {
    for (const on of [{}, { creditTopUps: true }, { credits: true }]) {
      expect(chooseCreditPack("small", ctx(on))).toMatchObject({ ok: false, status: 404 });
      expect(creditPackOffers(ctx(on))).toEqual([]);
    }
  });

  it("ON: the pack's one-off price and its credits; an unknown pack, or one with no price, is 404", () => {
    const on = ctx({ credits: true, creditTopUps: true });
    expect(chooseCreditPack("small", on)).toEqual({ ok: true, pack: "small", priceId: "price_small", credits: 100 });
    expect(chooseCreditPack("big", on)).toMatchObject({ ok: false, status: 404 });
    expect(chooseCreditPack("huge", on)).toMatchObject({ ok: false, status: 404 });
    expect(chooseCreditPack(undefined, on)).toMatchObject({ ok: false, status: 400 });
    expect(chooseCreditPack({ credits: 9999 }, on)).toMatchObject({ ok: false, status: 400 });
    expect(creditPackOffers(on)).toEqual([{ pack: "small", label: "100 credits", credits: 100 }]);
  });

  it("a session's metadata is a top-up only when it names the kind, an account and whole credits", () => {
    expect(topUpFrom({ kind: CREDIT_TOP_UP, user_id: "u1", pack: "small", credits: "100" })).toEqual({ userId: "u1", pack: "small", credits: 100 });
    expect(topUpFrom({ app_id: "a", price_id: "price_solo" })).toBeNull();
    expect(topUpFrom({ kind: CREDIT_TOP_UP, user_id: "u1", pack: "small", credits: "1.5" })).toBeNull();
    expect(topUpFrom({ kind: CREDIT_TOP_UP, pack: "small", credits: "10" })).toBeNull();
    expect(topUpFrom(null)).toBeNull();
  });
});

describe("the config check and the prices a built app needs", () => {
  it("names each mistake in meters and packs, and the switches that need another", () => {
    const bad: PricingConfig = {
      ...CONFIG,
      meters: { "nope.action": "reports", "report.generated": "has spaces" },
      creditPacks: { Bad: { label: " ", credits: 0 } },
    };
    const problems = pricingProblems({ switches: { ...OFF, creditTopUps: true, meteredUsage: true }, config: bad, priceIds: PRICES }, ACTIONS, ["comms", "payments"], false).join("\n");
    for (const part of ['"nope.action" is not a billable action', '"has spaces" is not a Stripe meter event name', 'credit pack "Bad"', "credits must be a whole number from 1", "it needs a label", "credits is off", "background queue is off"]) {
      expect(problems).toContain(part);
    }
    expect(pricingProblems(ctx({ meteredUsage: true, credits: true, creditTopUps: true }), ACTIONS, ["comms", "payments"], true)).toEqual([]);
  });

  it("missing prices: the usage prices with metered usage on, each pack's price with top-ups on", () => {
    expect(missingPrices(ctx({ meteredUsage: true, yearly: true }, { default: "p", "default.year": "py" }))).toEqual(["metered", "metered.year"]);
    expect(missingPrices(ctx({ credits: true, creditTopUps: true }))).toEqual(["credits.big"]);
    expect(missingPrices(ctx())).toEqual([]);
  });
});

describe("a cancelled or unpaid subscription keeps no tier's capabilities", () => {
  it("active, trialing and past_due keep their tier; cancelled, unpaid and incomplete count as no subscription", async () => {
    const on = ctx({ tiers: true });
    for (const status of ["active", "trialing", "past_due"]) {
      expect(await accountTier(db, await account(`${status}@x.test`, { priceId: "price_team", status }), on)).toBe("team");
    }
    for (const status of ["canceled", "unpaid", "incomplete", "incomplete_expired", "paused"]) {
      // the lowest tier, as for an account with no subscription; the paid gate decides access
      expect(await accountTier(db, await account(`${status}@x.test`, { priceId: "price_team", status }), on)).toBe("solo");
    }
  });
});

describe("bought credits", () => {
  it("a purchase is added once, however often the webhook arrives", async () => {
    const uid = await account("buyer@x.test");
    expect(await recordCreditPurchase(db, { userId: uid, credits: 100, ref: "cs_1" })).toBe(true);
    expect(await recordCreditPurchase(db, { userId: uid, credits: 100, ref: "cs_1" })).toBe(false);
    expect(await boughtCredits(db, uid)).toBe(100);
    expect(await spendBoughtCredits(db, { userId: uid, credits: 30, ref: "ev_1" })).toBe(true);
    expect(await spendBoughtCredits(db, { userId: uid, credits: 30, ref: "ev_1" })).toBe(false);
    expect(await boughtCredits(db, uid)).toBe(70);
    await expect(recordCreditPurchase(db, { userId: uid, credits: 0, ref: "cs_2" })).rejects.toThrow(RangeError);
  });

  it("the balance is the period's allowance left plus the bought credits; an action past the allowance draws from them", async () => {
    const on = ctx({ tiers: true, credits: true, creditTopUps: true });
    const uid = await account("solo@x.test", { priceId: "price_solo", status: "active" });
    await recordCreditPurchase(db, { userId: uid, credits: 6, ref: "cs_a" });
    expect(await creditBalance(db, uid, on, NOW)).toMatchObject({ included: 10, spent: 0, bought: 6, left: 16 });

    // 4 credits each: the first two come from the allowance (8 of 10)...
    for (const id of ["e1", "e2"]) {
      expect((await recordUsage(db, { userId: uid, action: "report.generated", eventId: id, at: NOW }, { ctx: on, actions: ACTIONS })).boughtCreditsSpent).toBe(0);
    }
    // ...the third uses the last 2 of the allowance and 2 bought credits.
    const third = await recordUsage(db, { userId: uid, action: "report.generated", eventId: "e3", at: NOW }, { ctx: on, actions: ACTIONS });
    expect(third.boughtCreditsSpent).toBe(2);
    expect(await creditBalance(db, uid, on, NOW)).toMatchObject({ included: 10, spent: 12, bought: 4, left: 4 });
    // a retry of the same action is counted once and draws nothing more
    expect(await recordUsage(db, { userId: uid, action: "report.generated", eventId: "e3", at: NOW }, { ctx: on, actions: ACTIONS })).toMatchObject({ recorded: false, boughtCreditsSpent: 0 });
    expect(await boughtCredits(db, uid)).toBe(4);
    // a fourth (4 credits) still fits on the bought credits; a fifth does not
    expect(await usageRefusal(db, uid, "report.generated", 1, on, NOW)).toBeNull();
    await recordUsage(db, { userId: uid, action: "report.generated", eventId: "e4", at: NOW }, { ctx: on, actions: ACTIONS });
    const refused = await usageRefusal(db, uid, "report.generated", 1, on, NOW);
    expect(refused?.status).toBe(429);
    expect((await refused!.json()).error).toMatch(/Buy more/);
  });

  it("OFF: credits are not counted, and nothing is drawn", async () => {
    const uid = await account("off@x.test", { priceId: "price_solo", status: "active" });
    const r = await recordUsage(db, { userId: uid, action: "report.generated", eventId: "x1", at: NOW }, { ctx: ctx(), actions: ACTIONS });
    expect(r).toMatchObject({ recorded: true, boughtCreditsSpent: 0, metered: false });
    expect(await creditBalance(db, uid, ctx(), NOW)).toEqual({ included: null, spent: 0, left: null, bought: 0, resetsAt: null });
  });
});

describe("metered usage: reported through the queue", () => {
  it("ON: the action is handed to the queue once, keyed by its event id", async () => {
    const uid = await account("meter@x.test", { priceId: "price_solo", status: "active", customer: "cus_1" });
    const submit = vi.fn(async () => ({ id: "job1", status: "queued" as const, existing: false, ranInline: false }));
    const r = await recordUsage(db, { userId: uid, action: "report.generated", quantity: 3, eventId: "m1", at: NOW }, { ctx: ctx({ meteredUsage: true }), actions: ACTIONS, submit });
    expect(r.metered).toBe(true);
    expect(submit).toHaveBeenCalledWith(db, {
      kind: METER_JOB_KIND,
      payload: { userId: uid, eventName: "reports", value: 3, identifier: "m1", timestamp: Math.floor(NOW.getTime() / 1000) },
      key: "meter:m1",
      userId: uid,
    });
    // a retried request: recorded once, reported once
    await recordUsage(db, { userId: uid, action: "report.generated", quantity: 3, eventId: "m1", at: NOW }, { ctx: ctx({ meteredUsage: true }), actions: ACTIONS, submit });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(await db.select().from(billableEvents).all()).toHaveLength(1);
  });

  it("OFF, or an action with no meter: nothing is reported", async () => {
    const uid = await account("nometer@x.test");
    const submit = vi.fn();
    await recordUsage(db, { userId: uid, action: "report.generated", eventId: "n1", at: NOW }, { ctx: ctx(), actions: ACTIONS, submit });
    await recordUsage(db, { userId: uid, action: "export.made", eventId: "n2", at: NOW }, { ctx: ctx({ meteredUsage: true }), actions: [...ACTIONS, "export.made"], submit });
    expect(submit).not.toHaveBeenCalled();
  });

  it("the job sends the account's Stripe customer; an account with none (a grant) has nothing to report", async () => {
    const paying = await account("pay@x.test", { priceId: "price_solo", status: "active", customer: "cus_9" });
    const free = await account("free@x.test");
    const send = vi.fn(async () => undefined);
    const payload = { userId: paying, eventName: "reports", value: 2, identifier: "ev9", timestamp: 1_800_000_000 };
    expect(await runMeterJob(payload, db, send)).toBe("sent");
    expect(send).toHaveBeenCalledWith({ eventName: "reports", customerId: "cus_9", value: 2, identifier: "ev9", timestamp: 1_800_000_000 });
    expect(await runMeterJob({ ...payload, userId: free }, db, send)).toBe("no-customer");
    expect(send).toHaveBeenCalledTimes(1);
    await expect(runMeterJob({ ...payload, value: 0 }, db, send)).rejects.toBeInstanceOf(PermanentJobError);
  });

  it("the job kind is registered, so the daily sweep can run it", () => {
    expect(jobKind(METER_JOB_KIND)?.concurrency).toBeGreaterThanOrEqual(1);
  });
});

describe("the request key on a checkout (issue 786)", () => {
  const req = (key?: string) => new Request("https://app.test/api/billing/checkout", { method: "POST", headers: key ? { "idempotency-key": key } : {} });

  it("the button's key: the same key, account and purchase give the same Stripe key", () => {
    const a = checkoutRequestKey(req("k-12345678"), "u1", "subscription:solo");
    expect(a).toEqual(checkoutRequestKey(req("k-12345678"), "u1", "subscription:solo"));
    expect(a).not.toEqual(checkoutRequestKey(req("k-12345678"), "u2", "subscription:solo"));
    expect(a).not.toEqual(checkoutRequestKey(req("k-12345678"), "u1", "subscription:team"));
    expect(a.ok && a.key).toMatch(/^checkout-[0-9a-f]{64}$/);
    expect(a.ok && a.key).not.toContain("u1");
  });

  it("no key sent: one key per account, purchase and minute; a malformed key is refused", () => {
    const t = new Date("2026-12-12T10:00:10Z");
    expect(checkoutRequestKey(req(), "u1", "x", t)).toEqual(checkoutRequestKey(req(), "u1", "x", new Date("2026-12-12T10:00:50Z")));
    expect(checkoutRequestKey(req(), "u1", "x", t)).not.toEqual(checkoutRequestKey(req(), "u1", "x", new Date("2026-12-12T10:01:01Z")));
    expect(checkoutRequestKey(req("short"), "u1", "x")).toMatchObject({ ok: false, status: 400 });
    expect(checkoutRequestKey(req("has spaces in it"), "u1", "x")).toMatchObject({ ok: false, status: 400 });
  });
});

describe("no action is counted without being charged for", () => {
  function sources(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      const rel = join(dir, name);
      if (statSync(rel).isDirectory()) out.push(...sources(rel));
      else if (/\.(ts|tsx)$/.test(name)) out.push(rel);
    }
    return out;
  }

  it("app code records usage through recordUsage, never recordBillableEvent directly", () => {
    const direct = [...sources("app"), ...sources("lib"), ...sources("components")]
      .filter((f) => !["lib/usage/billable-events.ts", "lib/pricing/usage.ts"].includes(f))
      .filter((f) => /recordBillableEvent\s*\(/.test(readFileSync(f, "utf8")));
    expect(direct).toEqual([]);
  });
});
