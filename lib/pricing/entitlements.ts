// Pricing options — the server half (app-business-core issue 379): what an account's
// tier lets it do, how much of each billable action it has left, and its credits.
//
//   • A tier is a named set of capability flags (config/pricing.ts). The capability's own
//     switch still decides whether it exists at all (404 when off, lib/capabilities/
//     guard.ts); the tier decides whether THIS account may use it (403 with a plain
//     upgrade message).
//   • Usage limits per tier — "the rate limit becomes the pricing architecture" (Matt
//     Murphy #186 (3)): at most N units of a billable action per day or month, counted
//     from the billable-event table (lib/usage/billable-events.ts, the single record
//     billing and analytics both read; Matt Murphy #258 (3)).
//   • Credits (Matt Murphy #258 (2)): a tier includes credits each period; each billable
//     action costs its credits; the balance is the allowance less what the period's
//     events cost, so there is no second count to drift from the events.
//
// Every option switched off means no restriction at all: the app behaves exactly as
// before issue 379. App code calls `tierRefusal` / `usageRefusal` at the start of an
// action's route and `recordBillableEvent` when the action succeeds.

import "server-only";

import { NextResponse } from "next/server";
import type { AppDatabase } from "@/lib/users";
import { getSubscriptionByUserId } from "@/lib/billing/subscriptions";
import { hasLiveGrant } from "@/lib/billing/grants";
import { countBillableUnits } from "@/lib/usage/billable-events";
import type { CapabilityFlag } from "@/config/capabilities";
import type { UsagePeriod } from "@/config/pricing";
import { appPricing, tierForPriceId, topTier, type PricingContext } from "@/lib/pricing/options";

/** The start of the period `at` falls in, in UTC: today, or this calendar month. */
export function periodStart(per: UsagePeriod, at: Date): Date {
  return per === "day"
    ? new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()))
    : new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}

/** The start of the next period: when a limit or the credits renew. */
export function periodEnd(per: UsagePeriod, at: Date): Date {
  const start = periodStart(per, at);
  return per === "day"
    ? new Date(start.getTime() + 86_400_000)
    : new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
}

/**
 * The tier an account is on: its subscription's price's tier; the top tier for an
 * account with a live grant (owner, tester, comp — they use the app free, in full).
 * Null while tiers are off.
 */
export async function accountTier(
  db: AppDatabase,
  userId: string,
  ctx: PricingContext = appPricing(),
  now: Date = new Date(),
): Promise<string | null> {
  if (!ctx.switches.tiers) return null;
  if (await hasLiveGrant(db, userId, now)) return topTier(ctx);
  const sub = await getSubscriptionByUserId(db, userId);
  return tierForPriceId(sub?.priceId ?? null, ctx);
}

/** Whether a tier includes a capability. Always true while tiers are off. */
export function tierIncludes(tier: string | null, flag: CapabilityFlag, ctx: PricingContext = appPricing()): boolean {
  if (!ctx.switches.tiers) return true;
  if (tier === null) return Object.keys(ctx.config.tiers).length === 0;
  return ctx.config.tiers[tier]?.capabilities.includes(flag) ?? false;
}

/** 403 with a plain message when the account's tier does not include `flag`; null when it may. */
export async function tierRefusal(
  db: AppDatabase,
  userId: string,
  flag: CapabilityFlag,
  ctx: PricingContext = appPricing(),
): Promise<Response | null> {
  if (!ctx.switches.tiers) return null;
  const tier = await accountTier(db, userId, ctx);
  if (tierIncludes(tier, flag, ctx)) return null;
  return NextResponse.json(
    { error: "Your plan does not include this. Change your plan to use it.", upgrade: true },
    { status: 403, headers: { "cache-control": "no-store" } },
  );
}

export interface UsageCheck {
  allowed: boolean;
  /** Units used this period (null when nothing limits the action). */
  used: number | null;
  /** The period's limit (null: unlimited). */
  max: number | null;
  /** When the limit renews (null: unlimited). */
  resetsAt: Date | null;
  /** The limit's period (null: unlimited). */
  per: UsagePeriod | null;
}

/** Whether `quantity` more units of `action` fit the account's tier limit this period. */
export async function checkUsage(
  db: AppDatabase,
  userId: string,
  action: string,
  quantity = 1,
  ctx: PricingContext = appPricing(),
  now: Date = new Date(),
): Promise<UsageCheck> {
  const unlimited: UsageCheck = { allowed: true, used: null, max: null, resetsAt: null, per: null };
  if (!ctx.switches.tiers) return unlimited;
  const tier = await accountTier(db, userId, ctx, now);
  const limit = tier ? ctx.config.tiers[tier]?.limits[action] : undefined;
  if (!limit) return unlimited;
  const used = await countBillableUnits(db, userId, action, periodStart(limit.per, now), periodEnd(limit.per, now));
  return { allowed: used + quantity <= limit.max, used, max: limit.max, resetsAt: periodEnd(limit.per, now), per: limit.per };
}

export interface CreditBalance {
  /** Credits included this period (null while credits are off: nothing is counted). */
  included: number | null;
  spent: number;
  left: number | null;
  resetsAt: Date | null;
}

/** The account's credits this period: the tier's allowance less what the period's events cost. */
export async function creditBalance(
  db: AppDatabase,
  userId: string,
  ctx: PricingContext = appPricing(),
  now: Date = new Date(),
): Promise<CreditBalance> {
  if (!ctx.switches.credits) return { included: null, spent: 0, left: null, resetsAt: null };
  const tier = await accountTier(db, userId, ctx, now);
  // With tiers off, the one plan's allowance is the default tier's (or the only tier's).
  const key = tier ?? ctx.config.defaultTier ?? Object.keys(ctx.config.tiers)[0] ?? null;
  const included = key ? (ctx.config.tiers[key]?.includedCredits ?? 0) : 0;
  const per = ctx.config.creditPeriod;
  const since = periodStart(per, now);
  const until = periodEnd(per, now);
  let spent = 0;
  for (const [action, cost] of Object.entries(ctx.config.creditCosts)) {
    spent += cost * (await countBillableUnits(db, userId, action, since, until));
  }
  return { included, spent, left: Math.max(0, included - spent), resetsAt: until };
}

/** 429 with a plain message when the tier limit or the credits would be passed; null when it fits. */
export async function usageRefusal(
  db: AppDatabase,
  userId: string,
  action: string,
  quantity = 1,
  ctx: PricingContext = appPricing(),
  now: Date = new Date(),
): Promise<Response | null> {
  const usage = await checkUsage(db, userId, action, quantity, ctx, now);
  if (!usage.allowed) {
    return NextResponse.json(
      {
        error: `You have used all ${usage.max} this plan allows per ${usage.per}. Change your plan for more, or wait until it renews.`,
        resetsAt: usage.resetsAt?.toISOString(),
        upgrade: true,
      },
      { status: 429, headers: { "cache-control": "no-store" } },
    );
  }
  const cost = ctx.switches.credits ? (ctx.config.creditCosts[action] ?? 0) * quantity : 0;
  if (cost > 0) {
    const credits = await creditBalance(db, userId, ctx, now);
    if (credits.left !== null && cost > credits.left) {
      return NextResponse.json(
        {
          error: "You have no credits left for this. They renew at the start of the next period.",
          resetsAt: credits.resetsAt?.toISOString(),
          upgrade: true,
        },
        { status: 429, headers: { "cache-control": "no-store" } },
      );
    }
  }
  return null;
}
