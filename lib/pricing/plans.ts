// The subscribe buttons the pricing options call for (app-business-core issue 379).
// Plain data, passed from a server component to the pay buttons
// (app/reactivate/ReactivateActions.tsx): with every option off, one "Subscribe"
// button and no body, exactly as before.

import { appPricing, tiersByRank, type BillingInterval, type PricingContext } from "@/lib/pricing/options";

export interface CheckoutPlan {
  /** The button's words. */
  label: string;
  /** The checkout request's body; null sends none (the one default price). */
  body: { tier?: string; interval?: BillingInterval } | null;
}

export function checkoutPlans(ctx: PricingContext = appPricing()): CheckoutPlan[] {
  const { switches, config } = ctx;
  const tiers = switches.tiers ? tiersByRank(ctx) : [];
  const plans: CheckoutPlan[] = [];
  if (tiers.length === 0) {
    plans.push({ label: "Subscribe", body: null });
    if (switches.yearly) plans.push({ label: "Subscribe yearly", body: { interval: "year" } });
    return plans;
  }
  for (const tier of tiers) {
    const label = config.tiers[tier]!.label;
    plans.push({ label: `Subscribe: ${label}`, body: { tier, interval: "month" } });
    if (switches.yearly) plans.push({ label: `Subscribe yearly: ${label}`, body: { tier, interval: "year" } });
  }
  return plans;
}
