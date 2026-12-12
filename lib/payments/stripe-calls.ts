// The real Stripe calls behind client payments (app-business-core #401; billing-gap-fill
// spec WP2–WP3). The services take them as a parameter (lib/payments/types.ts), so every
// rule is tested against a simulated Stripe; the routes pass these.
//
// Every call below is listed, with the right it needs, in lib/billing/permissions.ts, so
// the restricted key production runs on can be given exactly these rights
// (tests/unit/stripe-permissions.test.ts holds the list to the code). Installed with
// those rows by one CEO-run step (rule 22), because that list is a gate-locked money file.
//
// Every call after the account's creation runs ON THE OWNER'S connected account
// (`stripeAccount`): the client pays the owner directly, on a Standard account, with no
// application fee (W2.3 — zero factory margin; no call here takes one).

import "server-only";

import type Stripe from "stripe";
import { getStripe } from "@/lib/billing/stripe";
import { ownerAccountParams } from "@/lib/payments/account-params";
import { breakdownFrom } from "@/lib/payments/money";
import { flagsFromStripeAccount } from "@/lib/payments/account-state";
import type { PaymentsStripe } from "@/lib/payments/types";

type Expandable<T> = string | T | null | undefined;
const idOf = <T extends { id: string }>(v: Expandable<T>): string | null =>
  !v ? null : typeof v === "string" ? v : v.id;

export const stripeCalls: PaymentsStripe = {
  async createAccount({ email, metadata }) {
    // Accounts v2: Stripe refuses v1's `type: "standard"` for a new Connect platform
    // (house-starter ci.yml run 48648940940). What is asked for is in account-params.ts.
    const account = await getStripe().v2.core.accounts.create(ownerAccountParams({ email, metadata }));
    return { id: account.id };
  },

  async retrieveAccount(accountId) {
    return flagsFromStripeAccount(await getStripe().accounts.retrieve(accountId));
  },

  async onboardingLink(accountId, { refreshUrl, returnUrl }) {
    const link = await getStripe().accountLinks.create({
      account: accountId,
      type: "account_onboarding",
      refresh_url: refreshUrl,
      return_url: returnUrl,
    });
    return link.url;
  },

  async createPrice(accountId, { description, amount, currency, interval, metadata }) {
    const opts = { stripeAccount: accountId };
    const product = await getStripe().products.create({ name: description, metadata }, opts);
    const price = await getStripe().prices.create(
      {
        product: product.id,
        unit_amount: amount,
        currency: currency.toLowerCase(),
        ...(interval ? { recurring: { interval } } : {}),
        metadata,
      },
      opts,
    );
    return { productId: product.id, priceId: price.id };
  },

  async createCheckout(accountId, input) {
    const params: Stripe.Checkout.SessionCreateParams = {
      mode: input.recurring ? "subscription" : "payment",
      line_items: [{ price: input.priceId, quantity: 1 }],
      payment_method_types: input.paymentMethods as Stripe.Checkout.SessionCreateParams.PaymentMethodType[],
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      metadata: input.metadata,
      ...(input.customerEmail ? { customer_email: input.customerEmail } : {}),
      ...(input.expiresAt ? { expires_at: Math.floor(input.expiresAt.getTime() / 1000) } : {}),
      ...(input.recurring
        ? { subscription_data: { metadata: input.metadata } }
        : { payment_intent_data: { metadata: input.metadata } }),
    };
    const session = await getStripe().checkout.sessions.create(params, { stripeAccount: accountId });
    if (!session.url) throw new Error("lib/payments/stripe-calls.ts: Stripe returned a checkout session with no page address.");
    if (typeof session.expires_at !== "number") {
      throw new Error("lib/payments/stripe-calls.ts: Stripe returned a checkout session with no closing time.");
    }
    return { id: session.id, url: session.url, expiresAt: new Date(session.expires_at * 1000) };
  },

  async paymentBreakdown(accountId, paymentIntentId) {
    const pi = await getStripe().paymentIntents.retrieve(
      paymentIntentId,
      { expand: ["latest_charge.balance_transaction"] },
      { stripeAccount: accountId },
    );
    const charge = typeof pi.latest_charge === "object" ? pi.latest_charge : null;
    const bt = charge && typeof charge.balance_transaction === "object" ? charge.balance_transaction : null;
    return breakdownFrom(bt);
  },

  async invoicePaymentIntent(accountId, invoiceId) {
    const invoice = await getStripe().invoices.retrieve(
      invoiceId,
      { expand: ["payments"] },
      { stripeAccount: accountId },
    );
    const paid = invoice.payments?.data.find((p) => p.status === "paid") ?? invoice.payments?.data[0];
    return idOf(paid?.payment?.payment_intent as Expandable<Stripe.PaymentIntent>);
  },
};
