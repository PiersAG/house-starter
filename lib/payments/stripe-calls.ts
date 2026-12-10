// The real Stripe calls behind client payments (app-business-core #401) — NOT YET
// INSTALLED.
//
// Every Stripe call the app makes must be listed in lib/billing/permissions.ts, so the
// restricted key production runs on can be given exactly those rights
// (tests/unit/stripe-permissions.test.ts). That list is a gate-locked money file, so its
// new rows and these calls are installed together by one CEO-run step (rule 22), in the
// same landing that switches the capability to built (config/capabilities.ts). Until
// then every call below refuses loudly and `payments` is not built, so no switch for it
// is offered.
//
// The services take these calls as a parameter (lib/payments/types.ts) and are tested
// against a simulated Stripe either way.

import "server-only";

import type { PaymentsStripe } from "@/lib/payments/types";

function notInstalled(): never {
  throw new Error(
    "lib/payments/stripe-calls.ts: client payments' Stripe calls are not installed yet — they land " +
      "with their rows in lib/billing/permissions.ts (app-business-core #401).",
  );
}

export const stripeCalls: PaymentsStripe = {
  createAccount: async () => notInstalled(),
  retrieveAccount: async () => notInstalled(),
  onboardingLink: async () => notInstalled(),
  createPrice: async () => notInstalled(),
  createCheckout: async () => notInstalled(),
  paymentBreakdown: async () => notInstalled(),
  invoicePaymentIntent: async () => notInstalled(),
};
