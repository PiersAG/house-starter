// The owner's payout account, in the catalog (app-business-core #401; W2.1–W2.2): which
// Connect Standard account belongs to which workspace, and the flags Stripe last
// reported for it. The only writer of payment_accounts.

import "server-only";

import { eq, sql } from "drizzle-orm";
import { paymentAccounts, type PaymentAccount } from "@/lib/schema";
import type { AppDatabase } from "@/lib/users";
import type { AccountFlags } from "@/lib/payments/account-state";

/** The workspace's payout account, or null when it has not started connecting one. */
export async function getPaymentAccount(catalog: AppDatabase, tenantId: string): Promise<PaymentAccount | null> {
  const rows = await catalog.select().from(paymentAccounts).where(eq(paymentAccounts.tenantId, tenantId)).limit(1).all();
  return rows[0] ?? null;
}

/** The workspace a Connect notice's account belongs to, or null for an account this app did not make. */
export async function tenantForAccount(catalog: AppDatabase, stripeAccountId: string): Promise<string | null> {
  const rows = await catalog
    .select({ tenantId: paymentAccounts.tenantId })
    .from(paymentAccounts)
    .where(eq(paymentAccounts.stripeAccountId, stripeAccountId))
    .limit(1)
    .all();
  return rows[0]?.tenantId ?? null;
}

/** Record a newly made account for the workspace (it starts with every flag off). */
export async function recordNewAccount(catalog: AppDatabase, tenantId: string, stripeAccountId: string): Promise<void> {
  await catalog.insert(paymentAccounts).values({ tenantId, stripeAccountId }).run();
}

/** Store the flags Stripe reported for an account (on return from sign-up, or account.updated). */
export async function saveAccountFlags(catalog: AppDatabase, stripeAccountId: string, flags: AccountFlags): Promise<boolean> {
  const res = await catalog
    .update(paymentAccounts)
    .set({
      chargesEnabled: flags.chargesEnabled,
      payoutsEnabled: flags.payoutsEnabled,
      detailsSubmitted: flags.detailsSubmitted,
      disabledReason: flags.disabledReason,
      updatedAt: sql`(unixepoch())`,
    })
    .where(eq(paymentAccounts.stripeAccountId, stripeAccountId))
    .run();
  return res.rowsAffected > 0;
}
