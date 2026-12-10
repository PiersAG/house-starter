// Payment requests in the owner's own database (app-business-core #401; W3.1, W4): the
// due items of the payments-due board. The only writer of payment_requests. Settling is
// idempotent: a request moves from due to paid once, whichever Stripe notice arrives
// first, and a repeat payment of a recurring request is recorded once per invoice.

import "server-only";

import { and, desc, eq, isNull, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { paymentRequests, type PaymentRequest } from "@/lib/schema";
import type { AppDatabase } from "@/lib/users";
import type { Breakdown } from "@/lib/payments/money";
import type { RecurringInterval } from "@/lib/payments/types";

export interface NewRequest {
  clientName: string;
  clientEmail: string | null;
  description: string;
  amount: number;
  currency: string;
  interval: RecurringInterval | null;
  linkedRef: string | null;
}

export async function createRequest(db: AppDatabase, input: NewRequest): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .insert(paymentRequests)
    .values({
      id,
      clientName: input.clientName,
      clientEmail: input.clientEmail,
      description: input.description,
      amount: input.amount,
      currency: input.currency,
      recurringInterval: input.interval,
      linkedRef: input.linkedRef,
    })
    .run();
  return id;
}

export async function setRequestPrice(db: AppDatabase, id: string, price: { productId: string; priceId: string }): Promise<void> {
  await db
    .update(paymentRequests)
    .set({ stripeProductId: price.productId, stripePriceId: price.priceId, updatedAt: sql`(unixepoch())` })
    .where(eq(paymentRequests.id, id))
    .run();
}

/** A request raised but whose price Stripe refused is removed, so the board never shows one that cannot be paid. */
export async function removeUnpricedRequest(db: AppDatabase, id: string): Promise<void> {
  await db.delete(paymentRequests).where(and(eq(paymentRequests.id, id), eq(paymentRequests.status, "due"))).run();
}

export async function getRequest(db: AppDatabase, id: string): Promise<PaymentRequest | null> {
  const rows = await db.select().from(paymentRequests).where(eq(paymentRequests.id, id)).limit(1).all();
  return rows[0] ?? null;
}

export async function listRequests(db: AppDatabase): Promise<PaymentRequest[]> {
  return db.select().from(paymentRequests).orderBy(desc(paymentRequests.createdAt)).all();
}

export async function markLinkIssued(db: AppDatabase, id: string): Promise<void> {
  await db
    .update(paymentRequests)
    .set({ linkIssuedAt: sql`(unixepoch())`, updatedAt: sql`(unixepoch())` })
    .where(eq(paymentRequests.id, id))
    .run();
}

/**
 * Make `page` the request's current payment page, only if the page it replaces is still
 * `previous` (null: none yet) and the request is still due. Returns false when another
 * opening of the link got there first, or the request was paid meanwhile: the caller then
 * hands out the page that won, and its own page's address is never given to anyone.
 */
export async function recordCheckoutPage(
  db: AppDatabase,
  id: string,
  previous: string | null,
  page: { id: string; url: string; expiresAt: Date },
): Promise<boolean> {
  const res = await db
    .update(paymentRequests)
    .set({ checkoutSessionId: page.id, checkoutUrl: page.url, checkoutExpiresAt: page.expiresAt, updatedAt: sql`(unixepoch())` })
    .where(
      and(
        eq(paymentRequests.id, id),
        eq(paymentRequests.status, "due"),
        previous === null ? isNull(paymentRequests.checkoutSessionId) : eq(paymentRequests.checkoutSessionId, previous),
      ),
    )
    .run();
  return res.rowsAffected > 0;
}

export interface Settlement {
  paymentIntentId: string | null;
  subscriptionId: string | null;
  invoiceId: string | null;
  breakdown: Breakdown | null;
  paidAt: Date;
}

/** Due → paid, once. Returns false when it was already paid (a repeated notice). */
export async function settleRequest(db: AppDatabase, id: string, s: Settlement): Promise<boolean> {
  const res = await db
    .update(paymentRequests)
    .set({
      status: "paid",
      paymentIntentId: s.paymentIntentId,
      stripeSubscriptionId: s.subscriptionId,
      stripeInvoiceId: s.invoiceId,
      fee: s.breakdown?.fee ?? null,
      net: s.breakdown?.net ?? null,
      paidAt: s.paidAt,
      updatedAt: sql`(unixepoch())`,
    })
    .where(and(eq(paymentRequests.id, id), eq(paymentRequests.status, "due")))
    .run();
  return res.rowsAffected > 0;
}

/**
 * Fill in what a later notice adds to an already-paid request (its subscription, its first
 * invoice, or its fee). Only empty fields are filled: what the first payment recorded is
 * never written over, so a second payment can never hide the first (the notice handler
 * reports a payment that is not the request's own before it gets here).
 */
export async function completeSettlement(db: AppDatabase, id: string, s: Partial<Settlement>): Promise<void> {
  const fill = (col: AnyColumn, v: string | number) => sql`coalesce(${col}, ${v})`;
  const set: Record<string, SQL> = {};
  if (s.subscriptionId) set.stripeSubscriptionId = fill(paymentRequests.stripeSubscriptionId, s.subscriptionId);
  if (s.invoiceId) set.stripeInvoiceId = fill(paymentRequests.stripeInvoiceId, s.invoiceId);
  if (s.paymentIntentId) set.paymentIntentId = fill(paymentRequests.paymentIntentId, s.paymentIntentId);
  if (s.breakdown) {
    set.fee = fill(paymentRequests.fee, s.breakdown.fee);
    set.net = fill(paymentRequests.net, s.breakdown.net);
  }
  if (Object.keys(set).length === 0) return;
  await db.update(paymentRequests).set({ ...set, updatedAt: sql`(unixepoch())` }).where(eq(paymentRequests.id, id)).run();
}

/** Has any row of this request (the first or a repeat) already recorded this invoice? */
export async function invoiceRecorded(db: AppDatabase, invoiceId: string): Promise<boolean> {
  const rows = await db
    .select({ id: paymentRequests.id })
    .from(paymentRequests)
    .where(eq(paymentRequests.stripeInvoiceId, invoiceId))
    .limit(1)
    .all();
  return rows.length > 0;
}

/** A later payment of a recurring request: its own paid row, pointing at the first. */
export async function recordRepeatPayment(db: AppDatabase, first: PaymentRequest, s: Settlement & { amount: number }): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .insert(paymentRequests)
    .values({
      id,
      clientName: first.clientName,
      clientEmail: first.clientEmail,
      description: first.description,
      amount: s.amount,
      currency: first.currency,
      recurringInterval: first.recurringInterval,
      linkedRef: first.linkedRef,
      repeatOf: first.id,
      status: "paid",
      stripeProductId: first.stripeProductId,
      stripePriceId: first.stripePriceId,
      stripeSubscriptionId: s.subscriptionId,
      stripeInvoiceId: s.invoiceId,
      paymentIntentId: s.paymentIntentId,
      fee: s.breakdown?.fee ?? null,
      net: s.breakdown?.net ?? null,
      paidAt: s.paidAt,
    })
    .run();
  return id;
}
