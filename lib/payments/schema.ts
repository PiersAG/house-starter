// The tables of client payments (app-business-core #401; billing-gap-fill-spec WP2–WP4),
// re-exported by lib/schema.ts, which stays the one schema module everything reads. Pure
// table definitions, like lib/schema.ts. DDL: lib/payments/sql.ts.

import "server-only";

import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * CATALOG. Client payments (app-business-core #401; billing-gap-fill-spec WP2): the
 * owner's own Stripe account, connected to this app's Stripe account as a Connect
 * Standard account. One row per workspace. Kept in the catalog because a Connect
 * notice names only the Stripe account, and the app must find whose workspace it is
 * before it opens that workspace's database. The three flags mirror Stripe's account
 * (account.updated); lib/payments/account-state.ts turns them into the owner-facing
 * state. Written only by lib/payments/accounts.ts.
 */
export const paymentAccounts = sqliteTable("payment_accounts", {
  tenantId: text("tenant_id").primaryKey(),
  stripeAccountId: text("stripe_account_id").notNull().unique(),
  chargesEnabled: integer("charges_enabled", { mode: "boolean" }).notNull().default(false),
  payoutsEnabled: integer("payouts_enabled", { mode: "boolean" }).notNull().default(false),
  detailsSubmitted: integer("details_submitted", { mode: "boolean" }).notNull().default(false),
  /** Stripe's requirements.disabled_reason, verbatim, when it gives one. */
  disabledReason: text("disabled_reason"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export type PaymentAccount = typeof paymentAccounts.$inferSelect;

/**
 * CATALOG. A client's payment link (#401, WP3.3): only a HASH of the link's token is
 * stored, so a database read never yields a working link. The client is not signed in,
 * so this row is how the pay route finds the workspace and the request — the caller
 * names neither. Written only by lib/payments/links.ts.
 */
export const paymentLinks = sqliteTable("payment_links", {
  tokenHash: text("token_hash").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  requestId: text("request_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

/**
 * CATALOG. Connect notice ids — the idempotency ledger for client payments (#401,
 * WP3.2: "checkout.session.completed (idempotent)"). The Connect webhook claims an
 * event id with one insert BEFORE acting; only the delivery whose insert won acts. A
 * failed handler releases its claim so Stripe's retry runs it. Kept apart from
 * stripe_events (the subscription webhook's ledger) so neither can read the other's
 * claims. Written only by lib/payments/webhook.ts.
 */
export const paymentEvents = sqliteTable("payment_events", {
  id: text("id").primaryKey(),
  /** "processing" while claimed, "done" once applied. */
  status: text("status").notNull().default("processing"),
  claimedAt: integer("claimed_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

/**
 * TENANT PLANE. Payment requests — the due items on the owner's payments-due board
 * (#401, WP3.1 and WP4). The owner raises one against a client; the client pays it
 * through a link on the owner's own Stripe account; the Connect notice settles it with
 * Stripe's fee shown (gross `amount`, `fee`, `net`). Amounts are in the currency's
 * smallest unit (pence). A recurring request (`recurringInterval` week or month) is a
 * mandate: the client agrees once at the first payment and each later payment Stripe
 * collects is recorded as its own paid row with `repeatOf` naming the first. Booking
 * writes its payments to this same table (booking spec D5). lib/payments/requests.ts.
 */
export const paymentRequests = sqliteTable("payment_requests", {
  id: text("id").primaryKey(),
  clientName: text("client_name").notNull(),
  clientEmail: text("client_email"),
  description: text("description").notNull(),
  amount: integer("amount").notNull(),
  currency: text("currency").notNull(),
  recurringInterval: text("recurring_interval", { enum: ["week", "month"] }),
  /** An optional reference to what the payment is for (a session, a booking). */
  linkedRef: text("linked_ref"),
  /** For a later payment of a recurring request: the first request's id. */
  repeatOf: text("repeat_of"),
  status: text("status", { enum: ["due", "paid"] }).notNull().default("due"),
  stripeProductId: text("stripe_product_id"),
  stripePriceId: text("stripe_price_id"),
  checkoutSessionId: text("checkout_session_id"),
  /** The current payment page's address and when Stripe closes it: a client who opens the
   *  link again is sent to this same page while it is open, never to a second one. */
  checkoutUrl: text("checkout_url"),
  checkoutExpiresAt: integer("checkout_expires_at", { mode: "timestamp" }),
  stripeSubscriptionId: text("stripe_subscription_id"),
  stripeInvoiceId: text("stripe_invoice_id"),
  paymentIntentId: text("payment_intent_id"),
  /** Stripe's fee and what reached the owner, in the smallest unit; null until known. */
  fee: integer("fee"),
  net: integer("net"),
  paidAt: integer("paid_at", { mode: "timestamp" }),
  /** When the owner last made a payment link for it (a manual act, WP3.3). */
  linkIssuedAt: integer("link_issued_at", { mode: "timestamp" }),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export type PaymentRequest = typeof paymentRequests.$inferSelect;
