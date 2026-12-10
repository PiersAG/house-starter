// The DDL for client payments (app-business-core #401; billing-gap-fill-spec WP2–WP4),
// kept beside the code that uses it and appended to the two migrations in lib/migrate.ts.
// Idempotent, like the rest of the migration. Kept in sync with lib/schema.ts
// (paymentAccounts, paymentLinks, paymentEvents, paymentRequests).
//
// CATALOG (control plane): what is needed to find a customer's workspace BEFORE its own
// database is opened — which Stripe account is whose (the Connect webhook names only the
// account), which workspace a client's payment link belongs to (the client is not signed
// in), and the ledger that makes each Connect notice apply once.
//
// TENANT (data plane): the payment requests themselves — the due items on the owner's
// payments-due board, in the owner's own database.

export const PAYMENTS_CATALOG_SQL = `
CREATE TABLE IF NOT EXISTS payment_accounts (
  tenant_id TEXT PRIMARY KEY NOT NULL,
  stripe_account_id TEXT NOT NULL,
  charges_enabled INTEGER NOT NULL DEFAULT 0,
  payouts_enabled INTEGER NOT NULL DEFAULT 0,
  details_submitted INTEGER NOT NULL DEFAULT 0,
  disabled_reason TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE UNIQUE INDEX IF NOT EXISTS payment_accounts_stripe_account_idx ON payment_accounts(stripe_account_id);

CREATE TABLE IF NOT EXISTS payment_links (
  token_hash TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS payment_links_request_idx ON payment_links(tenant_id, request_id);

CREATE TABLE IF NOT EXISTS payment_events (
  id TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL DEFAULT 'processing',
  claimed_at INTEGER NOT NULL DEFAULT (unixepoch())
);
`;

export const PAYMENTS_TENANT_SQL = `
CREATE TABLE IF NOT EXISTS payment_requests (
  id TEXT PRIMARY KEY NOT NULL,
  client_name TEXT NOT NULL,
  client_email TEXT,
  description TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  recurring_interval TEXT,
  linked_ref TEXT,
  repeat_of TEXT,
  status TEXT NOT NULL DEFAULT 'due',
  stripe_product_id TEXT,
  stripe_price_id TEXT,
  checkout_session_id TEXT,
  checkout_url TEXT,
  checkout_expires_at INTEGER,
  stripe_subscription_id TEXT,
  stripe_invoice_id TEXT,
  payment_intent_id TEXT,
  fee INTEGER,
  net INTEGER,
  paid_at INTEGER,
  link_issued_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS payment_requests_status_idx ON payment_requests(status, created_at);
`;
