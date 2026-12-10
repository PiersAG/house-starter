// What Stripe is asked for when an owner's payout account is made (app-business-core
// #401; billing-gap-fill-spec W2.1). One place, read by the real call
// (lib/payments/stripe-calls.ts) and by the check that runs it against real Stripe test
// mode on every CI run that has the test key (tests/integration/client-payments.test.ts),
// so the shape Stripe accepts is proven before a change merges.
//
// Stripe refuses Accounts v1 (`accounts.create({ type: "standard" })`) for a new Connect
// platform and asks for Accounts v2 (ci.yml run 48648940940). The v2 account below is
// what a Standard account was: the owner gets Stripe's full dashboard, Stripe collects
// its own fees from the owner and carries the losses (refunds, disputes), and the owner
// is the merchant of record, so clients pay the owner directly (direct charges, W2.3 —
// no application fee). Stripe's hosted sign-up collects everything else (identity,
// bank, tax). Read back, sign-up link and deletion stay on v1, which Stripe serves for
// a v2 account (proved on the real test account, house-starter PR #188).

import type Stripe from "stripe";

/**
 * The country the owners' businesses are in. Stripe needs it before it lets the account
 * take payments ("The field identity.country is required before setting
 * configuration.merchant", PR #188's run). The old v1 call gave the owner the app's
 * own country without asking; the template is for UK businesses (its legal terms are
 * UK, its default currency pounds), so GB. An app for another country changes it here.
 */
export const OWNER_COUNTRY = "GB";

export function ownerAccountParams(input: {
  email: string | null;
  metadata: { app_id: string; tenant_id: string };
}): Stripe.V2.Core.AccountCreateParams {
  return {
    identity: { country: OWNER_COUNTRY },
    dashboard: "full",
    defaults: { responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
    configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
    ...(input.email ? { contact_email: input.email } : {}),
    metadata: input.metadata,
  };
}
