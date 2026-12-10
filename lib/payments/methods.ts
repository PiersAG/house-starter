// Which payment methods a client's payment page offers (app-business-core #401; W3.2),
// from the owner's billing.payment_methods setting — limited to the methods with a
// written, tested payment path (Matt Murphy #146; tests/e2e/payment-paths.ts), exactly
// as the subscription checkout is (config/billing.ts paymentMethods, #780).
//
// Apple Pay and Google Pay are wallets Stripe shows on its card method, so both mean
// "card" here. Bacs Direct Debit has no tested path yet (it is "a registry-key change
// only" once UK owners ask, billing-gap-fill-spec), so it is not offered until one is
// written; tests/unit/payments-methods.test.ts holds this list to the payment paths.

/** The Checkout methods with a tested path. */
export const TESTED_METHODS = ["card"] as const;

const SETTING_TO_CHECKOUT: Record<string, string> = {
  card: "card",
  apple_pay: "card",
  google_pay: "card",
  bacs_debit: "bacs_debit",
};

/** The setting's value → the Checkout methods to offer (never empty: card when nothing else qualifies). */
export function checkoutMethods(setting: unknown): string[] {
  const chosen = Array.isArray(setting) ? setting : [];
  const out = new Set<string>();
  for (const m of chosen) {
    const checkout = typeof m === "string" ? SETTING_TO_CHECKOUT[m] : undefined;
    if (checkout && (TESTED_METHODS as readonly string[]).includes(checkout)) out.add(checkout);
  }
  return out.size > 0 ? [...out] : ["card"];
}
