// The Stripe permissions this app's billing code needs, and the key check that
// keeps a full-power key out of production (PiersAG/app-business-core#544,
// Matt Murphy #235: "issue a restricted key limited to what billing needs").
//
// A Stripe SECRET key (sk_…) can do everything on the account: move money,
// refund, read every customer. The app needs a short list of calls. So production
// runs on a RESTRICTED key (rk_…) created in the app's own Stripe account with
// exactly the permissions below and nothing else (docs/per-app-stripe-account.md,
// step 4).
//
// The list is held to the code by tests/unit/stripe-permissions.test.ts: every
// Stripe call in app/ and lib/ must appear here, and every row here must be in
// the doc's permission table. Adding a Stripe call without its permission fails
// the build — in production the restricted key would refuse it.
//
// Client payments (PiersAG/app-business-core#401) add the Connect calls: making
// each owner's account (through Accounts v2, which Stripe requires of a new Connect
// platform) and its sign-up link, reading it back, and — on the
// owner's connected account — the request's product and price, its payment page
// and the payment's fee. Those run with the Stripe-Account header on the owner's
// account; the restricted key needs the same permissions for connected accounts.
//
// Pricing options (PiersAG/app-business-core#379, #1416) add one call: metered usage
// reports each counted action to a Stripe meter (lib/pricing/stripe-meter.ts). Buying a
// pack of credits is a Checkout Session like the subscription's, so it needs no new
// permission.
//
// Booking (PiersAG/app-business-core#371) adds one call: paying a booking back, on the
// owner's connected account, when it is cancelled outside the cutoff, when the owner
// cancels it or its class session, or when its payment came after the slot was taken
// (lib/booking/stripe-calls.ts). Its payment page and price are client payments' calls.
//
// Signature checks on incoming webhooks (webhooks.constructEvent) are done
// locally with the endpoint's signing secret and need no key permission.

export interface StripePermission {
  /** The SDK resource the code calls, as written after getStripe(). */
  resource: string;
  /** The method called on it. */
  call: string;
  /** The permission's name on Stripe's restricted-key page. */
  permission: string;
  /** The access level to grant: "Read" or "Write". */
  access: "Read" | "Write";
  /** Why the app needs it. */
  why: string;
}

export const STRIPE_PERMISSIONS: readonly StripePermission[] = [
  {
    resource: "checkout.sessions",
    call: "create",
    permission: "Checkout Sessions",
    access: "Write",
    why: "Start a subscription (app/api/billing/checkout/route.ts), sell a pack of credits (app/api/billing/credits/route.ts, #379), and open a client's payment page on the owner's connected account (lib/payments/stripe-calls.ts).",
  },
  {
    resource: "billingPortal.sessions",
    call: "create",
    permission: "Customer portal",
    access: "Write",
    why: "Let a customer update their card or cancel (app/api/billing/portal/route.ts, lib/billing/gate.ts).",
  },
  {
    resource: "v2.core.accounts",
    call: "create",
    permission: "Accounts",
    access: "Write",
    why: "Make an owner's Connect payout account through Accounts v2, as a Standard account was: full Stripe dashboard, Stripe's fees and losses (lib/payments/stripe-calls.ts, lib/payments/account-params.ts, #401).",
  },
  {
    resource: "accounts",
    call: "retrieve",
    permission: "Accounts",
    access: "Write",
    why: "Read the owner's payout account back after Stripe's sign-up (lib/payments/stripe-calls.ts, #401); Write includes Read.",
  },
  {
    resource: "accountLinks",
    call: "create",
    permission: "Accounts",
    access: "Write",
    why: "Make the owner's link to Stripe's hosted sign-up page (lib/payments/stripe-calls.ts, #401).",
  },
  {
    resource: "products",
    call: "create",
    permission: "Products",
    access: "Write",
    why: "Give each payment request its own product on the owner's connected account (lib/payments/stripe-calls.ts, #401).",
  },
  {
    resource: "prices",
    call: "create",
    permission: "Prices",
    access: "Write",
    why: "Give each payment request its own price, so checkout never takes a raw amount (lib/payments/stripe-calls.ts, #401).",
  },
  {
    resource: "paymentIntents",
    call: "retrieve",
    permission: "PaymentIntents",
    access: "Read",
    why: "Read a client's payment and its balance transaction for Stripe's fee (lib/payments/stripe-calls.ts, #401).",
  },
  {
    resource: "invoices",
    call: "retrieve",
    permission: "Invoices",
    access: "Read",
    why: "Find the payment behind a repeating payment's invoice (lib/payments/stripe-calls.ts, #401).",
  },
  {
    resource: "billing.meterEvents",
    call: "create",
    permission: "Meter Events",
    access: "Write",
    why: "Report a counted action to the app's Stripe meter, with metered usage on (lib/pricing/stripe-meter.ts, #379).",
  },
  {
    resource: "refunds",
    call: "create",
    permission: "Refunds",
    access: "Write",
    why: "Pay a cancelled booking back in full on the owner's connected account (lib/booking/stripe-calls.ts, #371).",
  },
];

export type StripeKeyKind = "restricted" | "secret" | "unknown";

/** rk_… is a restricted key; sk_… is a full-power secret key. */
export function stripeKeyKind(key: string): StripeKeyKind {
  if (/^rk_(live|test)_/.test(key)) return "restricted";
  if (/^sk_(live|test)_/.test(key)) return "secret";
  return "unknown";
}

export type KeyScopeVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Production (VERCEL_ENV=production) accepts only a restricted key. Previews,
 * CI and local development run in Stripe test mode, where the factory's test
 * key is used (test data only, it cannot move real money), so they are not
 * refused. The reason never contains the key.
 */
export function checkStripeKeyScope(key: string, vercelEnv: string | undefined): KeyScopeVerdict {
  if (vercelEnv !== "production") return { ok: true };
  const kind = stripeKeyKind(key);
  if (kind === "restricted") return { ok: true };
  return {
    ok: false,
    reason:
      "lib/billing/stripe.ts: production refuses this Stripe key — it is " +
      (kind === "secret" ? "a full-power secret key (sk_…)" : "not a Stripe restricted key") +
      ". Create a restricted key (rk_…) in the app's Stripe account with only the permissions " +
      "in docs/per-app-stripe-account.md (step 4), store it as the app's billing key, and redeploy.",
  };
}
