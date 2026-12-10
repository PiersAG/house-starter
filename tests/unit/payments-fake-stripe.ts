// A simulated Stripe for the client-payments tests (app-business-core issue 401). It
// records every call with the connected account it ran on, so a test can assert what
// reached Stripe — the price id at checkout, no application fee, the right account —
// and its answers can be set per test.

import type { AccountFlags } from "@/lib/payments/account-state";
import type { Breakdown } from "@/lib/payments/money";
import type { CheckoutInput, PaymentsStripe, RecurringInterval } from "@/lib/payments/types";

export interface Call {
  name: keyof PaymentsStripe;
  account: string | null;
  input: unknown;
}

export class FakeStripe implements PaymentsStripe {
  calls: Call[] = [];
  flags: AccountFlags = { chargesEnabled: false, payoutsEnabled: false, detailsSubmitted: false, disabledReason: null };
  breakdown: Breakdown | null = { gross: 2500, fee: 58, net: 2442 };
  invoicePi: string | null = "pi_invoice_1";
  failNext: keyof PaymentsStripe | null = null;
  /** When the pages this fake makes close (Stripe's default is 24 hours after they are made). */
  checkoutExpiresAt = new Date("2026-12-11T12:00:00Z");
  private n = 0;

  private record(name: keyof PaymentsStripe, account: string | null, input: unknown) {
    this.calls.push({ name, account, input });
    if (this.failNext === name) {
      this.failNext = null;
      throw new Error(`simulated Stripe failure in ${name}`);
    }
  }

  async createAccount(input: { email: string | null; metadata: { app_id: string; tenant_id: string } }) {
    this.record("createAccount", null, input);
    return { id: `acct_test_${++this.n}` };
  }
  async retrieveAccount(accountId: string) {
    this.record("retrieveAccount", accountId, null);
    return this.flags;
  }
  async onboardingLink(accountId: string, urls: { refreshUrl: string; returnUrl: string }) {
    this.record("onboardingLink", accountId, urls);
    return `https://connect.stripe.test/setup/${accountId}`;
  }
  async createPrice(
    accountId: string,
    input: { description: string; amount: number; currency: string; interval: RecurringInterval | null; metadata: { app_id: string; request_id: string } },
  ) {
    this.record("createPrice", accountId, input);
    const k = ++this.n;
    return { productId: `prod_test_${k}`, priceId: `price_test_${k}` };
  }
  /** Run while Stripe is "making" a page (to put another opening of the link in between). */
  duringCheckout: (() => Promise<void>) | null = null;

  async createCheckout(accountId: string, input: CheckoutInput) {
    this.record("createCheckout", accountId, input);
    const during = this.duringCheckout;
    this.duringCheckout = null;
    if (during) await during();
    const k = ++this.n;
    return { id: `cs_test_${k}`, url: `https://checkout.stripe.test/c/cs_test_${k}`, expiresAt: this.checkoutExpiresAt };
  }
  async paymentBreakdown(accountId: string, paymentIntentId: string) {
    this.record("paymentBreakdown", accountId, paymentIntentId);
    return this.breakdown;
  }
  async invoicePaymentIntent(accountId: string, invoiceId: string) {
    this.record("invoicePaymentIntent", accountId, invoiceId);
    return this.invoicePi;
  }

  named(name: keyof PaymentsStripe): Call[] {
    return this.calls.filter((c) => c.name === name);
  }
}
