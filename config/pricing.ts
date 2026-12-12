// Pricing and packaging OPTIONS (app-business-core issue 379, BILL.07). The ONLY file a
// per-app build edits to switch a pricing option on and describe it.
//
// CEO ruling, 11 Dec 2026: the factory gives every app these OPTIONS, each off by
// default; choosing an app's prices, tiers, offers or packages stays with the CEO, per
// app, in Iterate. This file therefore sets no price, no tier and no offer. The
// structure ruled on 8 Nov 2026 (one price plus a yearly option at 10 times the monthly
// price, promotion codes on; tiers only once an app has 20 or more paying customers) is
// what an app is EXPECTED to choose; it is chosen per app, never here.
//
// Every price id lives in config/billing.ts `priceIds` (the money path), keyed by the
// names lib/pricing/options.ts `priceKey` builds:
//
//   "default"                — the one price (every app has it)
//   "default.year"           — the yearly price of the one price      (yearly on)
//   "<tier>"                 — a tier's monthly price                  (tiers on)
//   "<tier>.year"            — a tier's yearly price                   (tiers and yearly on)
//   "<base>.<region>"        — any of the above for a region           (regional prices on)
//   "metered", "metered.year" — the usage price added to every subscription (metered usage on)
//   "credits.<pack>"         — a one-off price for a pack of credits    (credit top-ups on)
//
// A regional price that is missing falls back to the same price without the region; any
// other missing price is refused at checkout ("that plan is not offered"), never
// silently swapped for another price.
//
// THE SWITCHES — each is a per-app switch tested in both states, like `background_jobs`:
// CI flips all of them at once with
// `node scripts/set-flag.mjs --flag pricing_options --state on|off` (ci.yml
// `pricing-matrix`), and tests/unit/pricing-*.test.ts run each one on and off on its own.
// OFF is enforced at the API: a checkout asking for a tier, the yearly price or a region
// while that option is off is refused (404), and the portal's change-plan page answers
// 404 while tiers are off. Nothing here is read from an environment variable.

import type { CapabilityFlag } from "@/config/capabilities";

export interface PricingSwitches {
  /** Named tiers: a tier is a set of capability flags with its own usage limits and price. */
  tiers: boolean;
  /** A yearly price beside each monthly one. */
  yearly: boolean;
  /** Stripe promotion codes at checkout (made in the app's own Stripe dashboard). */
  promotionCodes: boolean;
  /** Credits: each tier includes credits a period, spent by billable actions. */
  credits: boolean;
  /** Regional (purchasing-power) prices, chosen from the visitor's country. */
  regionalPricing: boolean;
  /**
   * Metered usage: billable actions reported to Stripe's metered billing (Stripe meters),
   * so the subscription's usage price charges for what was used (Matt Murphy #258 (2)).
   */
  meteredUsage: boolean;
  /** Credit top-ups: a one-off purchase of a pack of credits, kept until spent. Needs `credits`. */
  creditTopUps: boolean;
}

/** All off: the template sells the one price in config/billing.ts, exactly as before. */
export const pricingSwitches: PricingSwitches = {
  tiers: false,
  yearly: false,
  promotionCodes: false,
  credits: false,
  regionalPricing: false,
  meteredUsage: false,
  creditTopUps: false,
};

export type UsagePeriod = "day" | "month";

/** A pack of credits a customer can buy once (credit top-ups on). */
export interface CreditPack {
  /** The words on its button ("100 credits"). */
  label: string;
  /** How many credits it adds. They are kept until spent, not renewed or lost each period. */
  credits: number;
}

/** At most `max` units of one billable action per period (Matt Murphy #186 (3)). */
export interface UsageLimit {
  max: number;
  per: UsagePeriod;
}

export interface PricingTier {
  /** The name a customer sees ("Starter"). */
  label: string;
  /** Bigger plans have a higher rank; upgrade and downgrade are read from it. */
  rank: number;
  /**
   * The capability flags this tier includes. A capability switched on for the app but
   * not listed here is refused to accounts on this tier (lib/pricing/entitlements.ts).
   */
  capabilities: readonly CapabilityFlag[];
  /** Limits per billable action (config/billable-actions.ts); an action not listed is unlimited. */
  limits: Readonly<Record<string, UsageLimit>>;
  /** Credits included each credit period (credits on). */
  includedCredits: number;
}

export interface PricingConfig {
  /**
   * The tiers, by key. The key names its prices in config/billing.ts priceIds. Empty in
   * the template: an app's tiers are chosen with the CEO in Iterate.
   */
  tiers: Readonly<Record<string, PricingTier>>;
  /**
   * The tier an account counts as when its price belongs to no tier (the one `default`
   * price, or a subscription made before tiers were switched on). Null: the lowest rank.
   */
  defaultTier: string | null;
  /** Credits each unit of an action costs (credits on). An action not listed costs none. */
  creditCosts: Readonly<Record<string, number>>;
  /** The period included credits renew over. */
  creditPeriod: UsagePeriod;
  /**
   * Regions for regional prices, by key: the two-letter country codes (ISO 3166-1, as
   * Vercel's `x-vercel-ip-country` header gives them) that pay that region's price.
   * A country in no region pays the standard price.
   */
  regions: Readonly<Record<string, readonly string[]>>;
  /**
   * Metered usage: for each billable action reported to Stripe, the `event_name` of the
   * Stripe meter that counts it (made in the app's Stripe dashboard, Billing → Meters). An
   * action not listed is not reported.
   */
  meters: Readonly<Record<string, string>>;
  /**
   * Credit top-ups, by key. Each pack's price is `priceIds["credits.<key>"]` in
   * config/billing.ts: a one-off price (not a subscription) on the app's Stripe product.
   */
  creditPacks: Readonly<Record<string, CreditPack>>;
}

export const pricingConfig: PricingConfig = {
  tiers: {},
  defaultTier: null,
  creditCosts: {},
  creditPeriod: "month",
  regions: {},
  meters: {},
  creditPacks: {},
};
