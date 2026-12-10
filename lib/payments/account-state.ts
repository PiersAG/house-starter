// The owner-facing state of the owner's payout account (app-business-core #401;
// billing-gap-fill-spec W2.2): not_connected → onboarding_incomplete → active →
// restricted. Pure: it reads only the flags Stripe reports on the connected account
// (charges_enabled, payouts_enabled, details_submitted, requirements.disabled_reason),
// so the same rule decides the dashboard banner, the payment-request switch and the
// pay route.
//
// Payment requests are offered only in `active`. Every other state shows the owner one
// plain sentence and the one thing to do next.

export type ConnectState = "not_connected" | "onboarding_incomplete" | "active" | "restricted";

/** The flags this rule reads — what Stripe's account object and the catalog row share. */
export interface AccountFlags {
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  disabledReason: string | null;
}

/** The state for a workspace's payout account; null means it has none yet. */
export function connectState(flags: AccountFlags | null | undefined): ConnectState {
  if (!flags) return "not_connected";
  if (flags.chargesEnabled && flags.payoutsEnabled) return "active";
  // Stripe has the owner's details but is holding charges or payouts back (a check it
  // still needs, or a problem it found): the owner must go back to Stripe.
  if (flags.detailsSubmitted || flags.disabledReason) return "restricted";
  return "onboarding_incomplete";
}

/** What the owner reads for each state, and the button that moves it on. */
export const STATE_COPY: Record<ConnectState, { title: string; body: string; action: string | null }> = {
  not_connected: {
    title: "Connect your payout account",
    body: "To take payments from your clients, connect a Stripe account in your own name. Clients pay you directly; this app takes no share.",
    action: "Connect payments",
  },
  onboarding_incomplete: {
    title: "Finish connecting your payout account",
    body: "Stripe still needs a few details from you before clients can pay you. Payment requests stay switched off until then.",
    action: "Continue with Stripe",
  },
  active: {
    title: "Payments are on",
    body: "Clients can pay your payment requests. The money goes straight to your Stripe account.",
    action: null,
  },
  restricted: {
    title: "Stripe needs something from you",
    body: "Stripe has paused payments or payouts on your account until it gets more information. Payment requests stay switched off until Stripe is satisfied.",
    action: "Open Stripe",
  },
};

/** Stripe's account object reduced to the flags above (also used by the webhook). */
export function flagsFromStripeAccount(account: {
  charges_enabled?: boolean | null;
  payouts_enabled?: boolean | null;
  details_submitted?: boolean | null;
  requirements?: { disabled_reason?: string | null } | null;
}): AccountFlags {
  return {
    chargesEnabled: account.charges_enabled === true,
    payoutsEnabled: account.payouts_enabled === true,
    detailsSubmitted: account.details_submitted === true,
    disabledReason: account.requirements?.disabled_reason ?? null,
  };
}
