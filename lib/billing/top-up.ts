// A paid credit top-up (app-business-core issue 379), the webhook's half: called by
// lib/billing/webhook.ts once Stripe says a checkout made by app/api/billing/credits is
// paid (checkout.session.completed with payment_status "paid", or
// checkout.session.async_payment_succeeded). Kept beside the webhook in the gate-locked
// billing folder: it is the step that turns a payment into something the customer can
// spend.
//
// The pack's credits are added once per checkout session (lib/pricing/credits.ts keys
// them by its id), then a receipt goes through the background queue with its own request
// key and the account it is about. If the receipt cannot be queued, the purchase is taken
// back and the error re-thrown, so the event is released and Stripe's retry adds the
// credits and the receipt together. A top-up for an account that no longer exists adds
// nothing and is reported, so the operator refunds it in Stripe. The subscription is
// never touched.

import type { AppDatabase } from "@/lib/users";
import { getUserById } from "@/lib/users";
import { queueEmail } from "@/lib/jobs/email";
import { paymentReceiptTemplate } from "@/lib/email/templates/billing";
import { topUpFrom } from "@/lib/pricing/top-up";
import { forgetCreditPurchase, recordCreditPurchase } from "@/lib/pricing/credits";

/** The checkout session fields a top-up reads (a narrow shape, as in the webhook). */
export interface TopUpSession {
  id?: string | null;
  amount_total?: number | null;
  currency?: string | null;
  customer_email?: string | null;
  customer_details?: { email?: string | null } | null;
  metadata?: Record<string, string> | null;
}

export interface TopUpOptions {
  appName?: string;
  /** Where a problem the operator must fix is reported. */
  report: (message: string, context: Record<string, unknown>) => void | Promise<void>;
}

/** Add a paid top-up's credits once, with a receipt. */
export async function creditTopUpPaid(
  db: AppDatabase,
  s: TopUpSession,
  paidAt: Date,
  opts: TopUpOptions,
): Promise<void> {
  const topUp = topUpFrom(s.metadata);
  if (!topUp || !s.id) return;
  const user = await getUserById(db, topUp.userId);
  if (!user) {
    await opts.report("a credit top-up was paid for an account that no longer exists; refund it in Stripe", {
      session: s.id,
      credits: topUp.credits,
    });
    return;
  }
  if (!(await recordCreditPurchase(db, { userId: topUp.userId, credits: topUp.credits, ref: s.id, at: paidAt }))) return;
  const email = s.customer_details?.email ?? s.customer_email ?? user.email ?? null;
  if (!email) {
    await opts.report("top-up receipt not sent: no email address for the customer", { session: s.id });
    return;
  }
  try {
    await queueEmail(
      email,
      paymentReceiptTemplate,
      {
        appName: opts.appName ?? "App",
        amount: s.amount_total ?? 0,
        currency: s.currency ?? "gbp",
        paidAt: paidAt.toISOString(),
        invoiceUrl: null,
        credits: topUp.credits,
      },
      { db, key: `receipt:top-up:${s.id}`, userId: topUp.userId },
    );
  } catch (err) {
    // Take the purchase back so Stripe's retry adds it again and sends the receipt.
    await forgetCreditPurchase(db, s.id);
    throw err;
  }
}
