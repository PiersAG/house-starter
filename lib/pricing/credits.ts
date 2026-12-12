// Bought credits (app-business-core issue 379, credit top-ups; Matt Murphy #258 (2): "credit
// system"). A pack bought adds its credits to the account's ledger (lib/pricing/schema.ts);
// an action that costs more than the period's included credits draws the rest from it. The
// balance is the sum of the ledger, so there is no second count to drift. Each row names its
// cause (`ref`): a webhook delivered twice, or an action retried, is counted once.

import "server-only";

import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { creditLedger } from "@/lib/pricing/schema";
import type { AppDatabase } from "@/lib/users";

function wholeFromOne(n: number, what: string): void {
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`${what} must be a whole number from 1, got ${n}`);
}

/**
 * Add a bought pack's credits (the webhook, once Stripe says the pack is paid). `ref` is
 * Stripe's checkout session id. True when added; false when that purchase was already added.
 */
export async function recordCreditPurchase(
  db: AppDatabase,
  input: { userId: string; credits: number; ref: string; at?: Date },
): Promise<boolean> {
  wholeFromOne(input.credits, "credits");
  const result = await db
    .insert(creditLedger)
    .values({
      id: randomUUID(),
      userId: input.userId,
      delta: input.credits,
      reason: "purchase",
      ref: `purchase:${input.ref}`,
      createdAt: input.at ?? new Date(),
    })
    .onConflictDoNothing({ target: creditLedger.ref })
    .run();
  return result.rowsAffected === 1;
}

/**
 * Spend bought credits for one action (`ref` is its billable event's id). True when spent;
 * false when that action was already counted.
 */
export async function spendBoughtCredits(
  db: AppDatabase,
  input: { userId: string; credits: number; ref: string; at?: Date },
): Promise<boolean> {
  wholeFromOne(input.credits, "credits");
  const result = await db
    .insert(creditLedger)
    .values({
      id: randomUUID(),
      userId: input.userId,
      delta: -input.credits,
      reason: "spend",
      ref: `spend:${input.ref}`,
      createdAt: input.at ?? new Date(),
    })
    .onConflictDoNothing({ target: creditLedger.ref })
    .run();
  return result.rowsAffected === 1;
}

/** The bought credits the account has left (never below 0). */
export async function boughtCredits(db: AppDatabase, userId: string): Promise<number> {
  const rows = await db
    .select({ total: sql<number>`coalesce(sum(${creditLedger.delta}), 0)` })
    .from(creditLedger)
    .where(eq(creditLedger.userId, userId))
    .all();
  return Math.max(0, Number(rows[0]?.total ?? 0));
}

/**
 * Take back a purchase this delivery just added (the webhook, when its receipt could not
 * be queued), so Stripe's retry adds it again and sends the receipt.
 */
export async function forgetCreditPurchase(db: AppDatabase, ref: string): Promise<void> {
  await db.delete(creditLedger).where(eq(creditLedger.ref, `purchase:${ref}`)).run();
}
