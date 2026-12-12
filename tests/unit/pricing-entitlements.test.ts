// @vitest-environment node
// Pricing options, the server half (app-business-core issue 379): tiers as sets of
// capability flags, usage limits per tier (Matt Murphy #186 (3)), and credits spent by
// billable events (Matt Murphy #258 (2) and (3)). Each option on and off.

import { beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import { createUser, type AppDatabase } from "@/lib/users";
import { upsertSubscriptionByUserId } from "@/lib/billing/subscriptions";
import { grantAccess } from "@/lib/billing/grants";
import { billableEvents } from "@/lib/schema";
import type { PricingConfig, PricingSwitches } from "@/config/pricing";
import type { PricingContext } from "@/lib/pricing/options";
import {
  accountTier,
  checkUsage,
  creditBalance,
  periodEnd,
  periodStart,
  tierIncludes,
  tierRefusal,
  usageRefusal,
} from "@/lib/pricing/entitlements";

const OFF: PricingSwitches = { tiers: false, yearly: false, promotionCodes: false, credits: false, regionalPricing: false, meteredUsage: false, creditTopUps: false };
const CONFIG: PricingConfig = {
  tiers: {
    solo: { label: "Solo", rank: 1, capabilities: ["comms"], limits: { "report.generated": { max: 3, per: "day" } }, includedCredits: 10 },
    team: { label: "Team", rank: 2, capabilities: ["comms", "payments"], limits: { "report.generated": { max: 5, per: "month" } }, includedCredits: 40 },
  },
  defaultTier: null,
  creditCosts: { "report.generated": 4 },
  creditPeriod: "month",
  regions: {},
  meters: {},
  creditPacks: {},
};
const PRICES = { default: "price_default", solo: "price_solo", team: "price_team", "team.year": "price_team_year" };
const ctx = (on: Partial<PricingSwitches> = {}): PricingContext => ({ switches: { ...OFF, ...on }, config: CONFIG, priceIds: PRICES });

const NOW = new Date("2026-12-11T15:00:00Z");
let db: AppDatabase;

beforeEach(async () => {
  const client = createMigrationDatabase(":memory:");
  await runMigrations(client);
  db = drizzle(client) as AppDatabase;
});

async function account(email: string, priceId: string | null): Promise<string> {
  const id = (await createUser(db, { email, passwordHash: "hash" })).id;
  if (priceId) await upsertSubscriptionByUserId(db, { userId: id, status: "active", priceId, stripeSubscriptionId: `sub_${email}` });
  return id;
}

async function used(userId: string, quantity: number, at: Date = NOW): Promise<void> {
  // Written straight to the table: the template lists no billable actions of its own.
  await db.insert(billableEvents).values({ id: `${userId}-${at.toISOString()}-${quantity}`, userId, action: "report.generated", quantity, occurredAt: at }).run();
}

describe("periods are UTC days and calendar months", () => {
  it("start and end", () => {
    expect(periodStart("day", NOW).toISOString()).toBe("2026-12-11T00:00:00.000Z");
    expect(periodEnd("day", NOW).toISOString()).toBe("2026-12-12T00:00:00.000Z");
    expect(periodStart("month", NOW).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(periodEnd("month", NOW).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("tiers as sets of capability flags", () => {
  it("OFF: no tier, every capability allowed, no refusal", async () => {
    const uid = await account("off@example.com", "price_solo");
    expect(await accountTier(db, uid, ctx())).toBeNull();
    expect(tierIncludes(null, "payments", ctx())).toBe(true);
    expect(await tierRefusal(db, uid, "payments", ctx())).toBeNull();
  });

  it("ON: the subscription's price decides the tier, and the tier decides the capability", async () => {
    const solo = await account("solo@example.com", "price_solo");
    const team = await account("team@example.com", "price_team_year");
    expect(await accountTier(db, solo, ctx({ tiers: true }))).toBe("solo");
    expect(await accountTier(db, team, ctx({ tiers: true }))).toBe("team");
    const refused = await tierRefusal(db, solo, "payments", ctx({ tiers: true }));
    expect(refused?.status).toBe(403);
    expect(((await refused!.json()) as { upgrade?: boolean }).upgrade).toBe(true);
    expect(await tierRefusal(db, team, "payments", ctx({ tiers: true }))).toBeNull();
    expect(await tierRefusal(db, solo, "comms", ctx({ tiers: true }))).toBeNull();
  });

  it("ON: an upgrade is the webhook storing the new price — the tier follows it", async () => {
    const uid = await account("up@example.com", "price_solo");
    expect(await tierRefusal(db, uid, "payments", ctx({ tiers: true }))).not.toBeNull();
    await upsertSubscriptionByUserId(db, { userId: uid, status: "active", priceId: "price_team" });
    expect(await tierRefusal(db, uid, "payments", ctx({ tiers: true }))).toBeNull();
  });

  it("ON: an account with a live grant counts as the top tier", async () => {
    const uid = await account("comp@example.com", null);
    await grantAccess(db, { userId: uid, type: "comp" });
    expect(await accountTier(db, uid, ctx({ tiers: true }))).toBe("team");
  });
});

describe("usage limits per tier (Matt Murphy #186 (3))", () => {
  it("OFF: unlimited", async () => {
    const uid = await account("u-off@example.com", "price_solo");
    await used(uid, 99);
    expect(await checkUsage(db, uid, "report.generated", 1, ctx(), NOW)).toMatchObject({ allowed: true, max: null });
    expect(await usageRefusal(db, uid, "report.generated", 1, ctx(), NOW)).toBeNull();
  });

  it("ON: the tier's daily limit, counted from the billable-event table, renewing each day", async () => {
    const uid = await account("u-on@example.com", "price_solo");
    await used(uid, 2);
    await used(uid, 5, new Date("2026-12-10T23:59:00Z")); // yesterday: not counted
    expect(await checkUsage(db, uid, "report.generated", 1, ctx({ tiers: true }), NOW)).toMatchObject({ allowed: true, used: 2, max: 3, per: "day" });
    await used(uid, 1, new Date("2026-12-11T16:00:00Z"));
    const refused = await usageRefusal(db, uid, "report.generated", 1, ctx({ tiers: true }), new Date("2026-12-11T17:00:00Z"));
    expect(refused?.status).toBe(429);
    const body = (await refused!.json()) as { error: string; resetsAt: string };
    expect(body.error).toContain("all 3 this plan allows per day");
    expect(body.resetsAt).toBe("2026-12-12T00:00:00.000Z");
  });

  it("ON: a bigger tier has a bigger limit, and an action with no limit is unlimited", async () => {
    const uid = await account("u-team@example.com", "price_team");
    await used(uid, 4);
    expect((await checkUsage(db, uid, "report.generated", 1, ctx({ tiers: true }), NOW)).allowed).toBe(true);
    expect((await checkUsage(db, uid, "report.generated", 2, ctx({ tiers: true }), NOW)).allowed).toBe(false);
    expect(await checkUsage(db, uid, "client.invited", 1000, ctx({ tiers: true }), NOW)).toMatchObject({ allowed: true, max: null });
  });
});

describe("credits (Matt Murphy #258 (2))", () => {
  it("OFF: nothing is counted and nothing refused", async () => {
    const uid = await account("c-off@example.com", "price_solo");
    await used(uid, 50);
    expect(await creditBalance(db, uid, ctx(), NOW)).toEqual({ included: null, spent: 0, left: null, bought: 0, resetsAt: null });
    expect(await usageRefusal(db, uid, "report.generated", 1, ctx(), NOW)).toBeNull();
  });

  it("ON: the tier's allowance less the month's events at their cost; refused when it would go below 0", async () => {
    const uid = await account("c-on@example.com", "price_solo");
    await used(uid, 1, new Date("2026-12-02T10:00:00Z"));
    await used(uid, 1, new Date("2026-11-30T10:00:00Z")); // last month
    const c = ctx({ tiers: true, credits: true });
    expect(await creditBalance(db, uid, c, NOW)).toMatchObject({ included: 10, spent: 4, left: 6 });
    expect(await usageRefusal(db, uid, "report.generated", 1, c, NOW)).toBeNull();
    const refused = await usageRefusal(db, uid, "report.generated", 2, c, NOW);
    expect(refused?.status).toBe(429);
    expect(((await refused!.json()) as { error: string }).error).toContain("no credits left");
  });

  it("ON with tiers off: the one plan's allowance is the default (or first) tier's", async () => {
    const uid = await account("c-one@example.com", "price_default");
    expect(await creditBalance(db, uid, ctx({ credits: true }), NOW)).toMatchObject({ included: 10, left: 10 });
  });
});
