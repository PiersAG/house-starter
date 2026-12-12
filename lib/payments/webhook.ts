// Stripe's notices about the owners' connected accounts (app-business-core #401;
// billing-gap-fill-spec W2.1, W3.2). Received by app/api/payments/webhook — a Connect
// endpoint, signed with its own secret — after the signature is checked.
//
//   account.updated             → the payout account's flags (and so its state).
//   checkout.session.completed  → the request it was for is paid, with Stripe's fee.
//   invoice.paid                → a recurring request's payment: the first settles the
//                                 request, each later one is recorded as its own paid row.
//
// Every notice is claimed once in payment_events before anything is done, so two
// deliveries of one notice apply once; a failure releases the claim so Stripe's retry
// runs it again. A notice for an account this app did not make, or whose metadata names
// another workspace than the account's own, changes nothing and is reported.
//
// A payment that is not the request's own is never recorded over it (#401 review): a
// checkout notice from a page other than the request's current one, a second payment of a
// request already paid, or a repeating payment from another subscription than the
// request's changes nothing and is reported (rule 20), so the owner sees it and can refund.

import "server-only";

import { eq, sql } from "drizzle-orm";
import { paymentEvents } from "@/lib/schema";
import type { AppDatabase } from "@/lib/users";
import type { PaymentRequest } from "@/lib/schema";
import type { PaymentsStripe } from "@/lib/payments/types";
import { flagsFromStripeAccount } from "@/lib/payments/account-state";
import { saveAccountFlags, tenantForAccount } from "@/lib/payments/accounts";
import {
  completeSettlement,
  getRequest,
  invoiceRecorded,
  recordRepeatPayment,
  settleRequest,
} from "@/lib/payments/requests";

/** A claim older than this is taken over (a delivery that crashed mid-way). */
export const CLAIM_TAKEOVER_SECONDS = 600;

/** The parts of a Stripe event this handler reads (Stripe.Event, loosely typed: notices are outside input). */
export interface ConnectEvent {
  id: string;
  type: string;
  account?: string | null;
  created: number;
  data: { object: Record<string, unknown> };
}

export interface ConnectDeps {
  catalog: AppDatabase;
  openTenant: (tenantId: string) => Promise<AppDatabase>;
  stripe: PaymentsStripe;
  report: (message: string, context: Record<string, unknown>) => Promise<void>;
  /**
   * Told each time a checkout payment leaves a request paid (a retried notice tells it again, so
   * it finishes what a failed delivery started). Booking confirms the booking a request pays
   * for (lib/booking/payment.ts, issue 371); its failure fails the delivery, so Stripe retries.
   */
  onPaid?: (tenantId: string, tenant: AppDatabase, request: PaymentRequest) => Promise<void>;
}

export type Outcome = "applied" | "duplicate" | "ignored";

async function claim(catalog: AppDatabase, id: string): Promise<boolean> {
  const inserted = await catalog.insert(paymentEvents).values({ id }).onConflictDoNothing().run();
  if (inserted.rowsAffected > 0) return true;
  // Taken over only when the earlier claim is still "processing" and stale.
  const taken = await catalog
    .update(paymentEvents)
    .set({ claimedAt: sql`(unixepoch())` })
    .where(
      sql`${paymentEvents.id} = ${id} AND ${paymentEvents.status} = 'processing' AND ${paymentEvents.claimedAt} < unixepoch() - ${CLAIM_TAKEOVER_SECONDS}`,
    )
    .run();
  return taken.rowsAffected > 0;
}

async function finish(catalog: AppDatabase, id: string): Promise<void> {
  await catalog.update(paymentEvents).set({ status: "done" }).where(eq(paymentEvents.id, id)).run();
}

async function release(catalog: AppDatabase, id: string): Promise<void> {
  await catalog.delete(paymentEvents).where(eq(paymentEvents.id, id)).run();
}

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const idOf = (v: unknown): string | null =>
  str(v) ?? (v && typeof v === "object" ? str((v as { id?: unknown }).id) : null);
const metaOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

/** Both known and different: a payment that is not the one already recorded. */
const otherPayment = (recorded: string | null, notice: string | null): boolean =>
  recorded !== null && notice !== null && recorded !== notice;

const HANDLED = new Set(["account.updated", "checkout.session.completed", "invoice.paid"]);

export async function handleConnectEvent(d: ConnectDeps, event: ConnectEvent): Promise<Outcome> {
  if (!HANDLED.has(event.type)) return "ignored";
  if (!(await claim(d.catalog, event.id))) return "duplicate";
  try {
    const outcome = await apply(d, event);
    await finish(d.catalog, event.id);
    return outcome;
  } catch (err) {
    await release(d.catalog, event.id);
    throw err;
  }
}

async function apply(d: ConnectDeps, event: ConnectEvent): Promise<Outcome> {
  const obj = event.data.object;
  const accountId = str(event.account) ?? (event.type === "account.updated" ? str(obj.id) : null);
  if (!accountId) {
    await d.report("a Connect notice named no account", { event: event.id, type: event.type });
    return "ignored";
  }
  const tenantId = await tenantForAccount(d.catalog, accountId);
  if (!tenantId) {
    await d.report("a Connect notice for an account this app did not make", { event: event.id, type: event.type });
    return "ignored";
  }

  if (event.type === "account.updated") {
    await saveAccountFlags(d.catalog, accountId, flagsFromStripeAccount(obj as Parameters<typeof flagsFromStripeAccount>[0]));
    return "applied";
  }

  // A payment notice: its metadata must name this account's own workspace.
  const meta =
    event.type === "checkout.session.completed"
      ? metaOf(obj.metadata)
      : metaOf(metaOf(metaOf(obj.parent).subscription_details).metadata);
  const requestId = str(meta.request_id);
  if (!requestId) return "ignored"; // a payment the owner took some other way
  if (str(meta.tenant_id) !== tenantId) {
    await d.report("a Connect payment notice names another workspace than its account's", { event: event.id, type: event.type });
    return "ignored";
  }
  const tenant = await d.openTenant(tenantId);
  const req = await getRequest(tenant, requestId);
  if (!req) {
    await d.report("a Connect payment notice for a request that does not exist", { event: event.id, type: event.type });
    return "ignored";
  }
  const paidAt = new Date(event.created * 1000);

  if (event.type === "checkout.session.completed") {
    if (obj.payment_status !== "paid") return "ignored"; // e.g. a Direct Debit still clearing
    if (str(obj.id) !== req.checkoutSessionId) {
      await d.report("a Connect payment from a payment page that is not its request's current one", { event: event.id, type: event.type, request: req.id });
      return "ignored";
    }
    const subscriptionId = idOf(obj.subscription);
    const invoiceId = idOf(obj.invoice);
    let paymentIntentId = idOf(obj.payment_intent);
    if (!paymentIntentId && invoiceId) paymentIntentId = await d.stripe.invoicePaymentIntent(accountId, invoiceId);
    const breakdown = paymentIntentId ? await d.stripe.paymentBreakdown(accountId, paymentIntentId) : null;
    const s = { paymentIntentId, subscriptionId, invoiceId, breakdown, paidAt };
    const told = async (): Promise<Outcome> => {
      const paid = await getRequest(tenant, req.id);
      if (paid && d.onPaid) await d.onPaid(tenantId, tenant, paid);
      return "applied";
    };
    if (await settleRequest(tenant, req.id, s)) return told();
    // Already paid — by this same payment's invoice notice, or by another payment.
    const paid = (await getRequest(tenant, req.id))!;
    if (otherPayment(paid.paymentIntentId, paymentIntentId) || otherPayment(paid.stripeSubscriptionId, subscriptionId)) {
      await d.report("a second Connect payment for a request already paid", { event: event.id, type: event.type, request: req.id });
      return "ignored";
    }
    await completeSettlement(tenant, req.id, s);
    return told();
  }

  // invoice.paid — a recurring request's payment.
  const invoiceId = str(obj.id);
  if (!invoiceId) return "ignored";
  if (await invoiceRecorded(tenant, invoiceId)) return "duplicate";
  const paymentIntentId = await d.stripe.invoicePaymentIntent(accountId, invoiceId);
  const breakdown = paymentIntentId ? await d.stripe.paymentBreakdown(accountId, paymentIntentId) : null;
  const subscriptionId = idOf(metaOf(metaOf(obj.parent).subscription_details).subscription);
  const s = { paymentIntentId, subscriptionId, invoiceId, breakdown, paidAt };
  if (req.status === "paid" && otherPayment(req.stripeSubscriptionId, subscriptionId)) {
    await d.report("a Connect repeating payment from another subscription than its request's", { event: event.id, type: event.type, request: req.id });
    return "ignored";
  }
  if (req.status === "due") {
    if (!(await settleRequest(tenant, req.id, s))) await completeSettlement(tenant, req.id, s);
    return "applied";
  }
  if (req.stripeInvoiceId === null) {
    // The first payment settled through checkout before its invoice was known.
    await completeSettlement(tenant, req.id, s);
    return "applied";
  }
  const amount = typeof obj.amount_paid === "number" ? obj.amount_paid : req.amount;
  await recordRepeatPayment(tenant, req, { ...s, amount });
  return "applied";
}
