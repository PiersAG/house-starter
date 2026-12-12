// What a credit top-up's Stripe checkout session carries, read back by the webhook
// (app-business-core issue 379). Pure: no database, no Stripe. The checkout route
// (app/api/billing/credits/route.ts) writes these fields; lib/billing/webhook.ts reads them
// with topUpFrom() once Stripe says the session is paid, and adds the credits.

/** The `kind` written on a top-up's session metadata. */
export const CREDIT_TOP_UP = "credit_top_up";

export interface TopUp {
  userId: string;
  pack: string;
  credits: number;
}

/**
 * The top-up a checkout session paid for, or null when it is not one (a subscription's
 * checkout, or a session the app's own code did not make). Only a session whose metadata
 * names this kind, an account and a whole number of credits from 1 counts.
 */
export function topUpFrom(metadata: Record<string, string> | null | undefined): TopUp | null {
  if (!metadata || metadata.kind !== CREDIT_TOP_UP) return null;
  const userId = metadata.user_id;
  const credits = Number(metadata.credits);
  if (!userId || !metadata.pack || !Number.isInteger(credits) || credits < 1) return null;
  return { userId, pack: metadata.pack, credits };
}
