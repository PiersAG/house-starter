// The Stripe calls client payments makes (app-business-core #401), as one interface the
// services take as a parameter, so every rule in lib/payments is tested against a
// simulated Stripe and the routes pass the real one (lib/payments/stripe-calls.ts).
//
// Every call is on the OWNER's connected Standard account (the `Stripe-Account` header),
// never the app's own account, except creating that account and its sign-up link. The
// factory takes no application fee (W2.3: Standard accounts, direct charges, zero
// margin) — no call here carries one.

import type { AccountFlags } from "@/lib/payments/account-state";
import type { Breakdown } from "@/lib/payments/money";

export type RecurringInterval = "week" | "month";

export interface CheckoutInput {
  priceId: string;
  /** A recurring request starts a subscription on the owner's account (the client's mandate). */
  recurring: boolean;
  /** From billing.payment_methods. */
  paymentMethods: string[];
  successUrl: string;
  cancelUrl: string;
  /** Echoed back on the Connect notice, so the payment finds its request. */
  metadata: { app_id: string; tenant_id: string; request_id: string };
  customerEmail: string | null;
  /**
   * When Stripe closes the page (between 30 minutes and 24 hours ahead, Stripe's range); none:
   * Stripe's own 24 hours. Booking matches it to the slot's hold (booking spec B3, issue 371).
   */
  expiresAt?: Date;
}

/** A payment page Stripe made: its id, its address and when Stripe stops taking payment on it. */
export interface CheckoutPage {
  id: string;
  url: string;
  expiresAt: Date;
}

export interface PaymentsStripe {
  /** A new Connect Standard account for the owner, on this app's Stripe account. */
  createAccount(input: { email: string | null; metadata: { app_id: string; tenant_id: string } }): Promise<{ id: string }>;
  /** The account's current flags (read on return from Stripe's sign-up). */
  retrieveAccount(accountId: string): Promise<AccountFlags>;
  /** Stripe's hosted sign-up page for the owner (identity, bank, tax — Stripe's job, by law). */
  onboardingLink(accountId: string, urls: { refreshUrl: string; returnUrl: string }): Promise<string>;
  /** A product and price on the owner's account for one request: no raw amount reaches checkout. */
  createPrice(
    accountId: string,
    input: { description: string; amount: number; currency: string; interval: RecurringInterval | null; metadata: { app_id: string; request_id: string } },
  ): Promise<{ productId: string; priceId: string }>;
  /** Stripe's hosted payment page on the owner's account for that price, with when Stripe closes it. */
  createCheckout(accountId: string, input: CheckoutInput): Promise<CheckoutPage>;
  /** Gross, Stripe's fee and net of a payment on the owner's account; null until Stripe has them. */
  paymentBreakdown(accountId: string, paymentIntentId: string): Promise<Breakdown | null>;
  /** The payment behind a paid invoice on the owner's account (a recurring request's later payments). */
  invoicePaymentIntent(accountId: string, invoiceId: string): Promise<string | null>;
}
