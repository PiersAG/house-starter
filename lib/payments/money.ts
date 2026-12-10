// Amounts for client payments (app-business-core #401). Every amount is held as a whole
// number of the currency's smallest unit (pence, cents), never a float. The owner types
// "12.50"; the app stores 1250; Stripe is never sent a raw amount at checkout — the
// request's own Stripe price carries it (Matt Murphy #55: "replace every raw amount in
// your checkout flow with a Stripe price ID").

/** The currencies billing.currency offers (lib/settings/billing.settings.ts). */
export const CURRENCIES = ["GBP", "USD", "EUR"] as const;
export type Currency = (typeof CURRENCIES)[number];

/** The smallest and largest single request the template accepts (Stripe's own floor is 30p / 50c). */
export const MIN_AMOUNT = 100;
export const MAX_AMOUNT = 1_000_000;

/** "12.50" → 1250. Null for anything that is not a plain amount of at most two decimals within the limits. */
export function parseAmount(input: string): number | null {
  const s = input.trim();
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(minor) || minor < MIN_AMOUNT || minor > MAX_AMOUNT) return null;
  return minor;
}

/** 1250, "GBP" → "£12.50". */
export function formatAmount(minor: number, currency: string): string {
  return new Intl.NumberFormat("en-GB", { style: "currency", currency: currency.toUpperCase() }).format(minor / 100);
}

export function isCurrency(value: unknown): value is Currency {
  return typeof value === "string" && (CURRENCIES as readonly string[]).includes(value);
}

/** Gross, Stripe's fee and what reached the owner (W4.2 fee transparency). */
export interface Breakdown {
  gross: number;
  fee: number;
  net: number;
}

/**
 * The breakdown from the payment's balance transaction on the owner's account. Null when
 * Stripe has not produced one yet (the fee is then shown once it is known). A balance
 * transaction whose gross minus fee is not its net is refused rather than shown wrong.
 */
export function breakdownFrom(bt: { amount?: number | null; fee?: number | null; net?: number | null } | null | undefined): Breakdown | null {
  if (!bt || typeof bt.amount !== "number" || typeof bt.fee !== "number" || typeof bt.net !== "number") return null;
  if (bt.amount - bt.fee !== bt.net) {
    throw new Error("lib/payments/money.ts: Stripe's balance transaction does not add up (amount − fee ≠ net).");
  }
  return { gross: bt.amount, fee: bt.fee, net: bt.net };
}
