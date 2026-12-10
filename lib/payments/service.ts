// Client payments — what each route does, with its dependencies passed in
// (app-business-core #401; billing-gap-fill-spec WP2–WP3). The routes in
// app/api/payments/** are thin: they check the session, the request token and the
// capability, then call one of these with the real database handles and the real Stripe
// calls (lib/payments/stripe-calls.ts). The tests call the same functions with a
// simulated Stripe.
//
// Money goes from the client straight to the owner's own Stripe account (Connect
// Standard, direct charges); the factory takes no share (W2.3).

import "server-only";

import type { AppDatabase } from "@/lib/users";
import type { PaymentsStripe, RecurringInterval } from "@/lib/payments/types";
import { connectState, type ConnectState } from "@/lib/payments/account-state";
import { getPaymentAccount, recordNewAccount, saveAccountFlags } from "@/lib/payments/accounts";
import { issueLink, resolveLink } from "@/lib/payments/links";
import { isCurrency, parseAmount } from "@/lib/payments/money";
import {
  createRequest,
  getRequest,
  markLinkIssued,
  removeUnpricedRequest,
  recordCheckoutPage,
  setRequestPrice,
} from "@/lib/payments/requests";

/** A refusal the route answers with a plain sentence (never Stripe's own text). */
export class PaymentsRefusal extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "PaymentsRefusal";
  }
}

export interface Base {
  catalog: AppDatabase;
  stripe: PaymentsStripe;
  tenantId: string;
  appId: string;
  origin: string;
}

/** The workspace's payout-account state. */
export async function accountState(catalog: AppDatabase, tenantId: string): Promise<ConnectState> {
  return connectState(await getPaymentAccount(catalog, tenantId));
}

/**
 * Start (or resume) connecting the owner's payout account: make the Connect Standard
 * account the first time, then return Stripe's hosted sign-up page for it.
 */
export async function startConnect(d: Base & { email: string | null }): Promise<string> {
  let account = await getPaymentAccount(d.catalog, d.tenantId);
  if (!account) {
    const made = await d.stripe.createAccount({
      email: d.email,
      metadata: { app_id: d.appId, tenant_id: d.tenantId },
    });
    await recordNewAccount(d.catalog, d.tenantId, made.id);
    account = await getPaymentAccount(d.catalog, d.tenantId);
  }
  if (!account) throw new Error("lib/payments/service.ts: the payout account was not recorded.");
  if (connectState(account) === "active") {
    throw new PaymentsRefusal("Your payout account is already connected.", 409);
  }
  return d.stripe.onboardingLink(account.stripeAccountId, {
    refreshUrl: `${d.origin}/api/payments/connect/refresh`,
    returnUrl: `${d.origin}/api/payments/connect/return`,
  });
}

/** Read the account's flags from Stripe and store them (on return from sign-up). */
export async function refreshAccount(d: Pick<Base, "catalog" | "stripe" | "tenantId">): Promise<ConnectState> {
  const account = await getPaymentAccount(d.catalog, d.tenantId);
  if (!account) return "not_connected";
  const flags = await d.stripe.retrieveAccount(account.stripeAccountId);
  await saveAccountFlags(d.catalog, account.stripeAccountId, flags);
  return connectState(flags);
}

export interface RequestInput {
  clientName: unknown;
  clientEmail: unknown;
  description: unknown;
  amount: unknown;
  interval: unknown;
  linkedRef: unknown;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 && t.length <= max ? t : null;
}

/** Check what the owner typed; every refusal is one plain sentence. */
export function checkRequestInput(input: RequestInput): {
  clientName: string;
  clientEmail: string | null;
  description: string;
  amount: number;
  interval: RecurringInterval | null;
  linkedRef: string | null;
} {
  const clientName = text(input.clientName, 120);
  if (!clientName) throw new PaymentsRefusal("Enter the client's name.", 400);
  let clientEmail: string | null = null;
  if (input.clientEmail != null && input.clientEmail !== "") {
    const e = text(input.clientEmail, 254);
    if (!e || !EMAIL.test(e)) throw new PaymentsRefusal("Enter the client's email address in full, or leave it empty.", 400);
    clientEmail = e.toLowerCase();
  }
  const description = text(input.description, 200);
  if (!description) throw new PaymentsRefusal("Say what the payment is for.", 400);
  const amount = typeof input.amount === "string" ? parseAmount(input.amount) : null;
  if (amount === null) throw new PaymentsRefusal("Enter an amount between 1.00 and 10,000.00, with at most two decimals.", 400);
  let interval: RecurringInterval | null = null;
  if (input.interval === "week" || input.interval === "month") interval = input.interval;
  else if (input.interval != null && input.interval !== "" && input.interval !== "none") {
    throw new PaymentsRefusal("Choose how often it repeats: never, every week or every month.", 400);
  }
  const linkedRef = input.linkedRef == null || input.linkedRef === "" ? null : text(input.linkedRef, 120);
  if (input.linkedRef != null && input.linkedRef !== "" && !linkedRef) {
    throw new PaymentsRefusal("Keep the reference under 120 characters.", 400);
  }
  return { clientName, clientEmail, description, amount, interval, linkedRef };
}

/**
 * Raise a payment request: checked, stored as a due item, then given its own Stripe
 * price on the owner's account (so checkout never sees a raw amount). Refused until the
 * payout account is active (W2.2).
 */
export async function raiseRequest(
  d: Base & { tenant: AppDatabase; currency: unknown; input: RequestInput },
): Promise<string> {
  const account = await getPaymentAccount(d.catalog, d.tenantId);
  if (!account || connectState(account) !== "active") {
    throw new PaymentsRefusal("Connect your payout account before raising payment requests.", 409);
  }
  if (!isCurrency(d.currency)) throw new Error("lib/payments/service.ts: billing.currency is not a currency this template offers.");
  const v = checkRequestInput(d.input);
  const id = await createRequest(d.tenant, { ...v, currency: d.currency });
  try {
    const price = await d.stripe.createPrice(account.stripeAccountId, {
      description: v.description,
      amount: v.amount,
      currency: d.currency,
      interval: v.interval,
      metadata: { app_id: d.appId, request_id: id },
    });
    await setRequestPrice(d.tenant, id, price);
  } catch (err) {
    await removeUnpricedRequest(d.tenant, id);
    throw err;
  }
  return id;
}

/**
 * Make a payment link for a due request — always a manual act of the owner (W3.3), and
 * only while billing.payment_requests_enabled is on.
 */
export async function makeLink(
  d: Pick<Base, "catalog" | "tenantId" | "origin"> & { tenant: AppDatabase; requestId: string; enabled: unknown },
): Promise<string> {
  if (d.enabled !== true) throw new PaymentsRefusal("Payment links are switched off in Settings.", 409);
  const req = await getRequest(d.tenant, d.requestId);
  if (!req) throw new PaymentsRefusal("That payment request does not exist.", 404);
  if (req.status !== "due") throw new PaymentsRefusal("That payment request is already paid.", 409);
  if (!req.stripePriceId) throw new PaymentsRefusal("That payment request cannot be paid yet.", 409);
  const token = await issueLink(d.catalog, d.tenantId, req.id);
  await markLinkIssued(d.tenant, req.id);
  return `${d.origin}/api/payments/pay/${token}`;
}

export type PayOutcome =
  | { kind: "checkout"; url: string }
  | { kind: "paid" }
  | { kind: "unavailable" }
  | { kind: "not_found" };

/**
 * Stripe's clock and ours may differ a little: a page is reused until this long after the
 * closing time Stripe gave, so a second page is never made while the first could still
 * take a payment.
 */
export const PAGE_CLOSE_SLACK_MS = 5 * 60_000;

/**
 * A client follows a payment link: the token alone finds the workspace and the request.
 * A due request opens Stripe's hosted payment page on the owner's account (SAQ-A: card
 * details never touch this app).
 *
 * ONE PAYMENT PAGE AT A TIME (#401 review): a request has at most one page that can take a
 * payment. Opening the link again (two tabs, a refresh, a retry) sends the client to the
 * page already made, while Stripe still has it open; a new page is made only once Stripe has
 * closed the old one, so the old one can no longer be paid. Two openings at the same moment
 * both make a page, but only one is recorded (recordCheckoutPage) and both are sent to it;
 * the other page's address is never handed out, so nobody can pay it, and Stripe closes it.
 */
export async function openPayLink(d: {
  catalog: AppDatabase;
  stripe: PaymentsStripe;
  openTenant: (tenantId: string) => Promise<AppDatabase>;
  paymentMethods: (tenant: AppDatabase) => Promise<string[]>;
  token: string;
  origin: string;
  appId: string;
  /** The time now (tests set it). */
  now?: () => Date;
}): Promise<PayOutcome> {
  const link = await resolveLink(d.catalog, d.token);
  if (!link) return { kind: "not_found" };
  const tenant = await d.openTenant(link.tenantId);
  const req = await getRequest(tenant, link.requestId);
  if (!req) return { kind: "not_found" };
  if (req.status === "paid") return { kind: "paid" };
  const account = await getPaymentAccount(d.catalog, link.tenantId);
  if (!account || connectState(account) !== "active" || !req.stripePriceId) return { kind: "unavailable" };
  const now = (d.now ?? (() => new Date()))().getTime();
  const open = (r: typeof req): string | null =>
    r.checkoutSessionId && r.checkoutUrl && r.checkoutExpiresAt && now < r.checkoutExpiresAt.getTime() + PAGE_CLOSE_SLACK_MS
      ? r.checkoutUrl
      : null;
  const current = open(req);
  if (current) return { kind: "checkout", url: current };
  const back = `${d.origin}/api/payments/pay/${d.token}`;
  const session = await d.stripe.createCheckout(account.stripeAccountId, {
    priceId: req.stripePriceId,
    recurring: req.recurringInterval != null,
    paymentMethods: await d.paymentMethods(tenant),
    successUrl: `${back}?result=done`,
    cancelUrl: `${back}?result=cancelled`,
    metadata: { app_id: d.appId, tenant_id: link.tenantId, request_id: req.id },
    customerEmail: req.clientEmail,
  });
  if (await recordCheckoutPage(tenant, req.id, req.checkoutSessionId, session)) return { kind: "checkout", url: session.url };
  // Another opening of the link recorded its page first, or the request was paid meanwhile.
  const latest = await getRequest(tenant, req.id);
  if (!latest) return { kind: "not_found" };
  if (latest.status === "paid") return { kind: "paid" };
  const winner = open(latest);
  if (winner) return { kind: "checkout", url: winner };
  throw new Error("lib/payments/service.ts: the request's payment page changed while this one was made, and it has none open.");
}
