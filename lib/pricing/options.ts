// Pricing options — the pure half (app-business-core issue 379). No database, no
// server-only import: which price a checkout uses, which tier a price belongs to,
// whether a promotion-code box is shown, and whether config/pricing.ts is consistent.
// Every function takes the switches, the config and the price ids as arguments, with
// the app's own as defaults, so each option is unit-tested on and off on its own.

import { billingConfig } from "@/config/billing";
import { BILLABLE_ACTIONS } from "@/config/billable-actions";
import { enabledCapabilities } from "@/config/capabilities";
import { jobsConfig } from "@/config/jobs";
import {
  pricingConfig,
  pricingSwitches,
  type PricingConfig,
  type PricingSwitches,
} from "@/config/pricing";

export type BillingInterval = "month" | "year";

export interface PricingContext {
  switches: PricingSwitches;
  config: PricingConfig;
  /** config/billing.ts priceIds. */
  priceIds: Readonly<Record<string, string>>;
}

export function appPricing(): PricingContext {
  return { switches: pricingSwitches, config: pricingConfig, priceIds: billingConfig.priceIds };
}

/** The one price every app has; its key in priceIds. */
export const DEFAULT_PRICE = "default";

/** The priceIds key for a tier, an interval and a region (config/pricing.ts header). */
export function priceKey(tier: string, interval: BillingInterval, region: string | null): string {
  let key = tier;
  if (interval === "year") key += ".year";
  if (region) key += `.${region}`;
  return key;
}

/** The region a country pays, or null. Only with regional prices switched on. */
export function regionFor(country: string | null | undefined, ctx: PricingContext = appPricing()): string | null {
  if (!ctx.switches.regionalPricing || !country) return null;
  const code = country.trim().toUpperCase();
  for (const [region, countries] of Object.entries(ctx.config.regions)) {
    if (countries.includes(code)) return region;
  }
  return null;
}

/** What a customer asked to buy (the checkout request's body). */
export interface PlanChoice {
  tier?: unknown;
  interval?: unknown;
}

export type PriceChoice =
  | { ok: true; key: string; priceId: string; tier: string; interval: BillingInterval; region: string | null }
  | { ok: false; status: 400 | 404; error: string };

const NOT_OFFERED = "That plan is not offered.";

/**
 * The price a checkout uses. With every option off and nothing asked, this is
 * priceIds.default — exactly the checkout before issue 379. Asking for a tier while
 * tiers are off, or for the yearly price while yearly is off, is refused with 404: an
 * option switched off is not there.
 */
export function choosePrice(
  choice: PlanChoice,
  country: string | null | undefined,
  ctx: PricingContext = appPricing(),
): PriceChoice {
  const { switches, config, priceIds } = ctx;

  let interval: BillingInterval = "month";
  if (choice.interval !== undefined && choice.interval !== null) {
    if (choice.interval !== "month" && choice.interval !== "year") {
      return { ok: false, status: 400, error: "Choose monthly or yearly." };
    }
    if (choice.interval === "year" && !switches.yearly) {
      return { ok: false, status: 404, error: NOT_OFFERED };
    }
    interval = choice.interval;
  }

  let tier = DEFAULT_PRICE;
  if (choice.tier !== undefined && choice.tier !== null) {
    if (!switches.tiers) return { ok: false, status: 404, error: NOT_OFFERED };
    if (typeof choice.tier !== "string" || !Object.hasOwn(config.tiers, choice.tier)) {
      return { ok: false, status: 404, error: NOT_OFFERED };
    }
    tier = choice.tier;
  } else if (switches.tiers && Object.keys(config.tiers).length > 0) {
    // With tiers on, a checkout names its tier: there is no "the price" to fall back to.
    return { ok: false, status: 400, error: "Choose a plan." };
  }

  const region = regionFor(country, ctx);
  const plain = priceKey(tier, interval, null);
  const regional = region ? priceKey(tier, interval, region) : null;
  // A missing regional price falls back to the standard one; nothing else falls back.
  const key = regional && priceIds[regional] ? regional : plain;
  const priceId = priceIds[key];
  if (!priceId) return { ok: false, status: 404, error: NOT_OFFERED };
  return { ok: true, key, priceId, tier, interval, region: key === regional ? region : null };
}

/**
 * Extra checkout-session fields for the switched-on options. Promotion codes: Stripe's
 * own code box on its payment page (`allow_promotion_codes`); the codes are made in the
 * app's Stripe dashboard.
 */
export function checkoutPricingParams(
  ctx: PricingContext = appPricing(),
): { allow_promotion_codes?: true } {
  return ctx.switches.promotionCodes ? { allow_promotion_codes: true } : {};
}

/** The usage price's key for an interval (metered usage on): "metered" or "metered.year". */
export function meteredPriceKey(interval: BillingInterval): string {
  return interval === "year" ? "metered.year" : "metered";
}

/**
 * Every usage price id in config/billing.ts, so the webhook never takes the usage price for
 * the plan's price (a subscription with metered usage has two items).
 */
export function meteredPriceIds(ctx: PricingContext = appPricing()): Set<string> {
  const ids = new Set<string>();
  for (const [key, id] of Object.entries(ctx.priceIds)) {
    if (key === "metered" || key.startsWith("metered.")) ids.add(id);
  }
  return ids;
}

/**
 * The plan's price on a Stripe subscription: its first item that is not a usage (metered)
 * price. The webhook stores it, and the account's tier is read from it.
 */
export function planPriceId(
  items: ReadonlyArray<{ price?: { id?: string } | null }> | undefined,
  usagePrices: ReadonlySet<string> = meteredPriceIds(),
): string | null {
  for (const item of items ?? []) {
    const id = item.price?.id;
    if (id && !usagePrices.has(id)) return id;
  }
  return null;
}

export type LineItems =
  | { ok: true; items: Array<{ price: string; quantity?: number }> }
  | { ok: false; status: 404; error: string };

/**
 * The subscription checkout's line items: the plan's price, and with metered usage on (and
 * a meter listed) the usage price for the same interval (no quantity: Stripe counts it from the meter's
 * events). A usage price that is missing refuses the checkout, never a subscription that
 * would not charge for usage.
 */
export function checkoutLineItems(
  priceId: string,
  interval: BillingInterval,
  ctx: PricingContext = appPricing(),
): LineItems {
  const items: Array<{ price: string; quantity?: number }> = [{ price: priceId, quantity: 1 }];
  if (!meteringOn(ctx)) return { ok: true, items };
  const usage = ctx.priceIds[meteredPriceKey(interval)];
  if (!usage) return { ok: false, status: 404, error: NOT_OFFERED };
  items.push({ price: usage });
  return { ok: true, items };
}

/**
 * Whether usage is reported to Stripe: metered usage on, and at least one action listed in
 * `meters`. With none listed nothing is reported, so no usage price is needed.
 */
export function meteringOn(ctx: PricingContext = appPricing()): boolean {
  return ctx.switches.meteredUsage && Object.keys(ctx.config.meters).length > 0;
}

/** Whether credit top-ups are on: they need credits on too (a top-up adds credits). */
export function creditTopUpsOn(ctx: PricingContext = appPricing()): boolean {
  return ctx.switches.creditTopUps && ctx.switches.credits;
}

export type PackChoice =
  | { ok: true; pack: string; priceId: string; credits: number }
  | { ok: false; status: 400 | 404; error: string };

/**
 * The credit pack a top-up buys, and its one-off price. With top-ups off, or a pack that
 * does not exist or has no price, the answer is 404: an option switched off is not there.
 */
export function chooseCreditPack(pack: unknown, ctx: PricingContext = appPricing()): PackChoice {
  if (!creditTopUpsOn(ctx)) return { ok: false, status: 404, error: NOT_OFFERED };
  if (typeof pack !== "string" || !pack) return { ok: false, status: 400, error: "Choose a pack of credits." };
  if (!Object.hasOwn(ctx.config.creditPacks, pack)) return { ok: false, status: 404, error: NOT_OFFERED };
  const priceId = ctx.priceIds[`credits.${pack}`];
  if (!priceId) return { ok: false, status: 404, error: NOT_OFFERED };
  return { ok: true, pack, priceId, credits: ctx.config.creditPacks[pack]!.credits };
}

/** The packs on offer, for the app's "Buy credits" buttons; empty while top-ups are off. */
export function creditPackOffers(ctx: PricingContext = appPricing()): Array<{ pack: string; label: string; credits: number }> {
  if (!creditTopUpsOn(ctx)) return [];
  return Object.entries(ctx.config.creditPacks)
    .filter(([pack]) => Boolean(ctx.priceIds[`credits.${pack}`]))
    .map(([pack, p]) => ({ pack, label: p.label, credits: p.credits }));
}

/** The tiers, lowest rank first. */
export function tiersByRank(ctx: PricingContext = appPricing()): string[] {
  return Object.keys(ctx.config.tiers).sort((a, b) => ctx.config.tiers[a]!.rank - ctx.config.tiers[b]!.rank);
}

/**
 * The tier a subscription's price belongs to. Null while tiers are off (no tier
 * applies). A price that belongs to no tier (the one default price, or one made before
 * tiers were switched on) counts as `defaultTier`, else the lowest tier.
 */
export function tierForPriceId(
  priceId: string | null | undefined,
  ctx: PricingContext = appPricing(),
): string | null {
  if (!ctx.switches.tiers) return null;
  const order = tiersByRank(ctx);
  if (order.length === 0) return null;
  if (priceId) {
    for (const [key, id] of Object.entries(ctx.priceIds)) {
      if (id !== priceId) continue;
      const base = key.split(".")[0]!;
      if (Object.hasOwn(ctx.config.tiers, base)) return base;
    }
  }
  const fallback = ctx.config.defaultTier;
  return fallback && Object.hasOwn(ctx.config.tiers, fallback) ? fallback : order[0]!;
}

/** The highest tier, which an account with a live grant (owner, tester, comp) counts as. */
export function topTier(ctx: PricingContext = appPricing()): string | null {
  if (!ctx.switches.tiers) return null;
  const order = tiersByRank(ctx);
  return order.length ? order[order.length - 1]! : null;
}

/** Moving from one tier to another: up, down or neither. */
export function planChange(from: string, to: string, ctx: PricingContext = appPricing()): "upgrade" | "downgrade" | "same" {
  const a = ctx.config.tiers[from]?.rank;
  const b = ctx.config.tiers[to]?.rank;
  if (a === undefined || b === undefined || a === b) return "same";
  return b > a ? "upgrade" : "downgrade";
}

const KEY = /^[a-z][a-z0-9_-]*$/;
const COUNTRY = /^[A-Z]{2}$/;

/**
 * What is wrong with config/pricing.ts, as plain sentences; empty when it is
 * consistent. Checked whatever the switches say (tests/unit/pricing-config.test.ts), so a
 * mistake is found before the option is switched on.
 */
export function pricingProblems(
  ctx: PricingContext = appPricing(),
  actions: readonly string[] = BILLABLE_ACTIONS,
  capabilities: readonly string[] = Object.keys(enabledCapabilities),
  jobsOn: boolean = jobsConfig.enabled,
): string[] {
  const problems: string[] = [];
  const { config } = ctx;
  const ranks = new Set<number>();
  for (const [key, tier] of Object.entries(config.tiers)) {
    if (!KEY.test(key) || key === DEFAULT_PRICE || key === "year") {
      problems.push(`tier "${key}": a tier key is lower-case letters, digits, - or _, and not "default" or "year"`);
    }
    if (!Number.isInteger(tier.rank)) problems.push(`tier "${key}": rank must be a whole number`);
    if (ranks.has(tier.rank)) problems.push(`tier "${key}": another tier has rank ${tier.rank}`);
    ranks.add(tier.rank);
    for (const flag of tier.capabilities) {
      if (!capabilities.includes(flag)) problems.push(`tier "${key}": "${flag}" is not a capability flag`);
    }
    for (const [action, limit] of Object.entries(tier.limits)) {
      if (!actions.includes(action)) problems.push(`tier "${key}": "${action}" is not a billable action`);
      if (!Number.isInteger(limit.max) || limit.max < 0) problems.push(`tier "${key}": the limit on "${action}" must be a whole number from 0`);
      if (limit.per !== "day" && limit.per !== "month") problems.push(`tier "${key}": the limit on "${action}" is per day or per month`);
    }
    if (!Number.isInteger(tier.includedCredits) || tier.includedCredits < 0) {
      problems.push(`tier "${key}": includedCredits must be a whole number from 0`);
    }
  }
  if (config.defaultTier !== null && !Object.hasOwn(config.tiers, config.defaultTier)) {
    problems.push(`defaultTier "${config.defaultTier}" is not a tier`);
  }
  for (const [action, cost] of Object.entries(config.creditCosts)) {
    if (!actions.includes(action)) problems.push(`creditCosts: "${action}" is not a billable action`);
    if (!Number.isInteger(cost) || cost < 1) problems.push(`creditCosts: "${action}" must cost a whole number of credits from 1`);
  }
  if (config.creditPeriod !== "day" && config.creditPeriod !== "month") problems.push("creditPeriod is day or month");
  const seen = new Map<string, string>();
  for (const [region, countries] of Object.entries(config.regions)) {
    if (!KEY.test(region) || region === DEFAULT_PRICE || region === "year" || Object.hasOwn(config.tiers, region)) {
      problems.push(`region "${region}": a region key is lower-case letters, digits, - or _, and not "default", "year" or a tier`);
    }
    for (const country of countries) {
      if (!COUNTRY.test(country)) problems.push(`region "${region}": "${country}" is not a two-letter country code`);
      const other = seen.get(country);
      if (other) problems.push(`country ${country} is in two regions ("${other}" and "${region}")`);
      seen.set(country, region);
    }
  }
  const METER = /^[A-Za-z0-9_-]{1,100}$/;
  for (const [action, eventName] of Object.entries(config.meters)) {
    if (!actions.includes(action)) problems.push(`meters: "${action}" is not a billable action`);
    if (!METER.test(eventName)) problems.push(`meters: "${eventName}" is not a Stripe meter event name (letters, digits, - or _, at most 100)`);
  }
  for (const [pack, p] of Object.entries(config.creditPacks)) {
    if (!KEY.test(pack)) problems.push(`credit pack "${pack}": a pack key is lower-case letters, digits, - or _`);
    if (!Number.isInteger(p.credits) || p.credits < 1) problems.push(`credit pack "${pack}": credits must be a whole number from 1`);
    if (!p.label.trim()) problems.push(`credit pack "${pack}": it needs a label`);
  }
  if (ctx.switches.meteredUsage && !jobsOn) {
    problems.push("meteredUsage is on but the background queue is off (config/jobs.ts): usage is reported to Stripe through the queue");
  }
  if (ctx.switches.creditTopUps && !ctx.switches.credits) {
    problems.push("creditTopUps is on but credits is off: a top-up adds credits, so credits must be on");
  }
  return problems;
}

/**
 * The priceIds keys the switched-on options need and config/billing.ts does not have.
 * The template has none of them (it sets no price); a built app must have them all
 * (tests/unit/pricing-config.test.ts checks this in every app). Regional prices are
 * optional: a missing one falls back to the standard price.
 */
export function missingPrices(ctx: PricingContext = appPricing()): string[] {
  const { switches, config, priceIds } = ctx;
  const bases = switches.tiers && Object.keys(config.tiers).length > 0 ? Object.keys(config.tiers) : [DEFAULT_PRICE];
  const wanted: string[] = [];
  for (const base of bases) {
    wanted.push(priceKey(base, "month", null));
    if (switches.yearly) wanted.push(priceKey(base, "year", null));
  }
  if (meteringOn(ctx)) {
    wanted.push(meteredPriceKey("month"));
    if (switches.yearly) wanted.push(meteredPriceKey("year"));
  }
  if (creditTopUpsOn(ctx)) {
    for (const pack of Object.keys(config.creditPacks)) wanted.push(`credits.${pack}`);
  }
  return wanted.filter((key) => !priceIds[key]);
}

/** The largest plan body either billing route reads; a plan choice is a few dozen bytes. */
export const MAX_PLAN_BODY = 1024;

export type BodyRead<T> = { ok: true; value: T } | { ok: false; status: 400 | 413; error: string };

/**
 * Reads a billing route's optional JSON body, keeping only the fields named and refusing
 * anything else (over-posting, app-business-core #448): no body is `{}`; a body that is
 * not one JSON object, holds another field, or is too large is refused before any
 * database read or Stripe call.
 */
export function readPlanBody<K extends string>(raw: string, allowed: readonly K[]): BodyRead<Partial<Record<K, unknown>>> {
  if (raw.length > MAX_PLAN_BODY) return { ok: false, status: 413, error: "Request too large." };
  if (!raw.trim()) return { ok: true, value: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, error: "Choose a plan." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: "Choose a plan." };
  }
  const value: Partial<Record<K, unknown>> = {};
  for (const [key, field] of Object.entries(parsed)) {
    if (!(allowed as readonly string[]).includes(key)) return { ok: false, status: 400, error: "Choose a plan." };
    value[key as K] = field;
  }
  return { ok: true, value };
}
