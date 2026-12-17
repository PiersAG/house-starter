// The schema change log: every change to the database, with its way back
// (app-business-core issues 345 and 777).
//
// Matt Murphy #103: "write the rollback script at the same time it writes the
// migration plan if it cannot describe how to reverse it the migration is not
// ready to run." So every change to CATALOG_MIGRATION_SQL or TENANT_MIGRATION_SQL
// (lib/migrate.ts) gets an entry here IN THE SAME PR, naming what it adds and the
// SQL that takes it back out — or, rarely, an explicit `irreversible` reason.
// tests/unit/migration-changes.test.ts fails the PR when:
//   • the DDL declares a table, column or index no change lists (no entry);
//   • an entry has neither `reverse` nor `irreversible`;
//   • a reverse does not actually remove what its change added (each reverse is
//     run against a fresh database, then the migration is re-run to put it back);
//   • something a change added has gone from the DDL without a `contract` change.
//
// EXPAND / CONTRACT (issue 345). Code is rolled back on its own — a Vercel
// rollback does not roll the database back — so a release may only ADD to the
// schema (expand). Removing or renaming a column (contract) is a later, separate
// change, made only once no released version reads it: a `contract` entry names
// the change after which nothing used it (`unusedSince`), and the test refuses
// it while the app's code still names the column. Then rolling back one version
// never meets a database it cannot read.
//
// `npx tsx scripts/schema-change-draft.ts` prints the entry a new DDL change
// needs, with its reverse SQL drafted.

import { COMMS_SCHEMA_CHANGES } from "@/lib/migrations/changes-comms";
import { JOBS_SCHEMA_CHANGES } from "@/lib/migrations/changes-jobs";
import { PRICING_SCHEMA_CHANGES } from "@/lib/migrations/changes-pricing";
import { LOCALE_SCHEMA_CHANGES } from "@/lib/migrations/changes-locale";
import { BOOKING_SCHEMA_CHANGES } from "@/lib/migrations/changes-booking";
import { AI_SCHEMA_CHANGES } from "@/lib/migrations/changes-ai";

export type Plane = "catalog" | "tenant";

export interface SchemaChange {
  id: string;
  date: string;
  plane: Plane;
  kind: "baseline" | "expand" | "contract";
  summary: string;
  /** "table", "table.column" or "index:name". */
  adds: string[];
  /** contract changes only: what it takes out of the DDL. */
  removes?: string[];
  /** contract changes only: the change after which no released code read `removes`. */
  unusedSince?: string;
  /** SQL that takes this change back out of a database. */
  reverse: string | null;
  /** Why there is no reverse, when there is none. */
  irreversible?: string;
}

const BASELINE_REASON =
  "The first recorded schema: reversing it is deleting the database. Restore from a backup instead (docs/recovery.md).";

export const SCHEMA_CHANGES: SchemaChange[] = [
  {
    id: "0001-baseline-catalog",
    date: "2026-11-02",
    plane: "catalog",
    kind: "baseline",
    summary: "The catalog schema as it stood when the change log began.",
    adds: [
      "access_grants",
      "access_grants.expires_at",
      "access_grants.granted_at",
      "access_grants.granted_by",
      "access_grants.id",
      "access_grants.note",
      "access_grants.type",
      "access_grants.user_id",
      "audit_events",
      "audit_events.action",
      "audit_events.actor",
      "audit_events.after",
      "audit_events.before",
      "audit_events.id",
      "audit_events.occurred_at",
      "audit_events.request_id",
      "audit_events.subject_user_id",
      "audit_events.target",
      "audit_events.tenant_id",
      "billing_disputes",
      "billing_disputes.amount",
      "billing_disputes.closed_at",
      "billing_disputes.currency",
      "billing_disputes.evidence_due_by",
      "billing_disputes.opened_at",
      "billing_disputes.reason",
      "billing_disputes.status",
      "billing_disputes.stripe_charge_id",
      "billing_disputes.stripe_customer_id",
      "billing_disputes.stripe_dispute_id",
      "billing_disputes.updated_at",
      "billing_invoices",
      "billing_invoices.amount_due",
      "billing_invoices.amount_paid",
      "billing_invoices.attempt_count",
      "billing_invoices.currency",
      "billing_invoices.dunning_emails_sent",
      "billing_invoices.hosted_invoice_url",
      "billing_invoices.last_failed_at",
      "billing_invoices.paid_at",
      "billing_invoices.receipt_sent_at",
      "billing_invoices.status",
      "billing_invoices.stripe_customer_id",
      "billing_invoices.stripe_invoice_id",
      "billing_invoices.updated_at",
      "billing_invoices.user_id",
      "credential_events",
      "credential_events.access",
      "credential_events.credential",
      "credential_events.event",
      "credential_events.expires_at",
      "credential_events.id",
      "credential_events.ip",
      "credential_events.occurred_at",
      "credential_events.service",
      "credential_events.tenant_id",
      "error_events",
      "error_events.context",
      "error_events.digest",
      "error_events.id",
      "error_events.level",
      "error_events.message",
      "error_events.method",
      "error_events.occurred_at",
      "error_events.request_id",
      "error_events.route",
      "error_events.stack",
      "index:audit_events_subject_idx",
      "index:billing_invoices_customer_idx",
      "index:credential_events_occurred_idx",
      "index:error_events_occurred_idx",
      "index:log_events_occurred_idx",
      "index:log_events_request_idx",
      "index:password_reset_tokens_user_idx",
      "index:revoked_sessions_jti_idx",
      "index:setting_definitions_capability_idx",
      "index:subscriptions_customer_idx",
      "index:tenant_access_events_cross_idx",
      "index:tenant_access_events_tenant_idx",
      "index:user_mfa_recovery_codes_user_idx",
      "log_events",
      "log_events.action",
      "log_events.duration_ms",
      "log_events.event",
      "log_events.fields",
      "log_events.id",
      "log_events.level",
      "log_events.method",
      "log_events.occurred_at",
      "log_events.request_id",
      "log_events.route",
      "log_events.status",
      "log_events.tenant_id",
      "log_events.user_id",
      "operator_setting_values",
      "operator_setting_values.key",
      "operator_setting_values.updated_at",
      "operator_setting_values.value",
      "password_reset_tokens",
      "password_reset_tokens.created_at",
      "password_reset_tokens.expires_at",
      "password_reset_tokens.id",
      "password_reset_tokens.token_hash",
      "password_reset_tokens.used_at",
      "password_reset_tokens.user_id",
      "revoked_sessions",
      "revoked_sessions.id",
      "revoked_sessions.jti",
      "revoked_sessions.revoked_at",
      "revoked_sessions.user_id",
      "setting_definitions",
      "setting_definitions.bounds",
      "setting_definitions.capability",
      "setting_definitions.client_scoped",
      "setting_definitions.description",
      "setting_definitions.enum_values",
      "setting_definitions.factory_default",
      "setting_definitions.functional_group",
      "setting_definitions.key",
      "setting_definitions.label",
      "setting_definitions.operator_only",
      "setting_definitions.owner_editable",
      "setting_definitions.requires_flag",
      "setting_definitions.value_type",
      "stripe_events",
      "stripe_events.claimed_at",
      "stripe_events.id",
      "stripe_events.processed_at",
      "stripe_events.status",
      "subscriptions",
      "subscriptions.created_at",
      "subscriptions.current_period_end",
      "subscriptions.id",
      "subscriptions.past_due_at",
      "subscriptions.price_id",
      "subscriptions.status",
      "subscriptions.stripe_customer_id",
      "subscriptions.stripe_subscription_id",
      "subscriptions.trial_ends_at",
      "subscriptions.updated_at",
      "subscriptions.user_id",
      "tenant_access_events",
      "tenant_access_events.cross_tenant",
      "tenant_access_events.id",
      "tenant_access_events.occurred_at",
      "tenant_access_events.request_id",
      "tenant_access_events.route",
      "tenant_access_events.session_tenant_id",
      "tenant_access_events.tenant_id",
      "tenant_access_events.user_id",
      "tenants",
      "tenants.created_at",
      "tenants.db_auth_token",
      "tenants.db_url",
      "tenants.id",
      "tenants.label",
      "tenants.provisioner",
      "user_mfa_recovery_codes",
      "user_mfa_recovery_codes.code_hash",
      "user_mfa_recovery_codes.created_at",
      "user_mfa_recovery_codes.id",
      "user_mfa_recovery_codes.used_at",
      "user_mfa_recovery_codes.user_id",
      "user_mfa_totp",
      "user_mfa_totp.confirmed_at",
      "user_mfa_totp.created_at",
      "user_mfa_totp.failed_attempts",
      "user_mfa_totp.id",
      "user_mfa_totp.last_used_step",
      "user_mfa_totp.secret_ciphertext",
      "user_mfa_totp.secret_iv",
      "user_mfa_totp.secret_tag",
      "user_mfa_totp.user_id",
      "users",
      "users.created_at",
      "users.email",
      "users.id",
      "users.name",
      "users.password_hash",
      "users.role",
      "users.sessions_valid_from",
      "users.tenant_id",
    ],
    reverse: null,
    irreversible: BASELINE_REASON,
  },
  {
    id: "0001-baseline-tenant",
    date: "2026-11-02",
    plane: "tenant",
    kind: "baseline",
    summary: "The tenant schema as it stood when the change log began.",
    adds: [
      "index:record_events_by_record",
      "record_events",
      "record_events.action",
      "record_events.actor",
      "record_events.data",
      "record_events.entity",
      "record_events.entity_key",
      "record_events.id",
      "record_events.occurred_at",
      "record_events.version",
      "setting_values",
      "setting_values.client_id",
      "setting_values.key",
      "setting_values.scope",
      "setting_values.updated_at",
      "setting_values.value",
      "setting_values.version",
      "tenant_meta",
      "tenant_meta.created_at",
      "tenant_meta.id",
      "tenant_meta.label",
      "tenant_meta.tenant_id",
    ],
    reverse: null,
    irreversible: BASELINE_REASON,
  },
  {
    id: "0002-account-deletion-and-retention",
    date: "2026-11-02",
    plane: "catalog",
    kind: "expand",
    summary:
      "Account deletion and the retention engine (Dispatch AE, house-starter #152; app-business-core #722, #791): the erasure ledger, records kept after deletion, and when an account was deactivated and is due to be erased.",
    adds: [
      "erasures",
      "erasures.erased_at",
      "erasures.requested_at",
      "erasures.tenant_id",
      "erasures.user_id",
      "retained_records",
      "retained_records.clock_started_at",
      "retained_records.data",
      "retained_records.expires_at",
      "retained_records.id",
      "retained_records.legal_basis",
      "retained_records.record_key",
      "retained_records.source_table",
      "retained_records.subject_user_id",
      "users.deactivated_at",
      "users.deletion_due_at",
    ],
    reverse:
      "ALTER TABLE users DROP COLUMN deactivated_at;\nALTER TABLE users DROP COLUMN deletion_due_at;\nDROP TABLE IF EXISTS erasures;\nDROP TABLE IF EXISTS retained_records;",
  },
  {
    id: "0003-hosting-orphans-and-email-events",
    date: "2026-11-02",
    plane: "catalog",
    kind: "expand",
    summary:
      "Hosting and accounts (Dispatch AG, house-starter #154; app-business-core #358, #757, #857): customer databases waiting for the factory's sweep, the email provider's delivery reports, and new accounts held switched off until their database is ready (each sign-up's tenant id is listed in tenant_orphans before its database is asked for).",
    adds: [
      "email_events", "email_events.bounce_kind", "email_events.id", "email_events.message_id",
      "email_events.received_at", "email_events.type", "index:email_events_received_idx",
      "tenant_orphans", "tenant_orphans.cleared_at", "tenant_orphans.reason",
      "tenant_orphans.recorded_at", "tenant_orphans.tenant_id", "users.signup_pending_since",
    ],
    reverse:
      "DROP INDEX IF EXISTS email_events_received_idx;\nDROP TABLE IF EXISTS email_events;\nDROP TABLE IF EXISTS tenant_orphans;\nALTER TABLE users DROP COLUMN signup_pending_since;",
  },
  {
    id: "0004-session-records",
    date: "2026-11-03",
    plane: "catalog",
    kind: "expand",
    summary:
      "Sign-in sessions (Dispatch AH, house-starter #155; app-business-core #506, #519, #741): one row per signed-in device, for the device cap and list, the new-device alert, impossible travel and the session's risk score (lib/session/sql.ts).",
    adds: [
      "index:user_sessions_user_idx",
      "user_sessions",
      "user_sessions.country",
      "user_sessions.device_id",
      "user_sessions.device_label",
      "user_sessions.end_reason",
      "user_sessions.ended_at",
      "user_sessions.id",
      "user_sessions.last_seen_at",
      "user_sessions.latitude",
      "user_sessions.longitude",
      "user_sessions.risk_score",
      "user_sessions.started_at",
      "user_sessions.user_id",
    ],
    reverse:
      "DROP INDEX IF EXISTS user_sessions_user_idx;\nDROP TABLE IF EXISTS user_sessions;",
  },
  {
    id: "0005-billable-events",
    date: "2026-11-07",
    plane: "catalog",
    kind: "expand",
    summary:
      "Billable actions (Dispatch BB; app-business-core #808): one row per action a customer performed that the app counts for billing and analytics (lib/usage/billable-events.ts).",
    adds: [
      "billable_events",
      "billable_events.action",
      "billable_events.id",
      "billable_events.occurred_at",
      "billable_events.quantity",
      "billable_events.user_id",
      "index:billable_events_user_action_idx",
    ],
    reverse:
      "DROP INDEX IF EXISTS billable_events_user_action_idx;\nDROP TABLE IF EXISTS billable_events;",
  },
  {
    id: "0006-client-payments-catalog",
    date: "2026-12-10",
    plane: "catalog",
    kind: "expand",
    summary:
      "Client payments (issue 401): each workspace's connected Stripe account, the hashes of clients' payment links, and the Connect notices' idempotency ledger (lib/payments/).",
    adds: [
      "index:payment_accounts_stripe_account_idx", "index:payment_links_request_idx",
      "payment_accounts", "payment_accounts.charges_enabled", "payment_accounts.created_at",
      "payment_accounts.details_submitted", "payment_accounts.disabled_reason",
      "payment_accounts.payouts_enabled", "payment_accounts.stripe_account_id",
      "payment_accounts.tenant_id", "payment_accounts.updated_at", "payment_events",
      "payment_events.claimed_at", "payment_events.id", "payment_events.status", "payment_links",
      "payment_links.created_at", "payment_links.request_id", "payment_links.tenant_id",
      "payment_links.token_hash",
    ],
    reverse:
      "DROP INDEX IF EXISTS payment_accounts_stripe_account_idx;\nDROP INDEX IF EXISTS payment_links_request_idx;\nDROP TABLE IF EXISTS payment_accounts;\nDROP TABLE IF EXISTS payment_events;\nDROP TABLE IF EXISTS payment_links;",
  },
  {
    id: "0007-client-payments-requests",
    date: "2026-12-10",
    plane: "tenant",
    kind: "expand",
    summary:
      "Client payments (issue 401): the payment requests on the owner's payments-due board, in the owner's own database (lib/payments/requests.ts).",
    adds: [
      "index:payment_requests_status_idx", "payment_requests", "payment_requests.amount",
      "payment_requests.checkout_session_id", "payment_requests.client_email",
      "payment_requests.client_name", "payment_requests.created_at", "payment_requests.currency",
      "payment_requests.description", "payment_requests.fee", "payment_requests.id",
      "payment_requests.link_issued_at", "payment_requests.linked_ref", "payment_requests.net",
      "payment_requests.paid_at", "payment_requests.payment_intent_id",
      "payment_requests.recurring_interval", "payment_requests.repeat_of",
      "payment_requests.status", "payment_requests.stripe_invoice_id",
      "payment_requests.stripe_price_id", "payment_requests.stripe_product_id",
      "payment_requests.stripe_subscription_id", "payment_requests.updated_at",
    ],
    reverse:
      "DROP INDEX IF EXISTS payment_requests_status_idx;\nDROP TABLE IF EXISTS payment_requests;",
  },
  // Messaging (issue 402): kept beside this list so the file stays under the line limit.
  ...COMMS_SCHEMA_CHANGES,
  {
    id: "0010-client-payments-one-page",
    date: "2026-12-10",
    plane: "tenant",
    kind: "expand",
    summary:
      "Client payments (issue 401): each request keeps its current payment page's address and closing time, so opening the link again reuses that page and a client is never given two pages to pay (lib/payments/service.ts).",
    adds: ["payment_requests.checkout_expires_at", "payment_requests.checkout_url"],
    reverse:
      "ALTER TABLE payment_requests DROP COLUMN checkout_expires_at;\nALTER TABLE payment_requests DROP COLUMN checkout_url;",
  },
  // Background jobs (issue 786): kept beside this list, like messaging.
  ...JOBS_SCHEMA_CHANGES,
  // Credit top-ups (issue 379): kept beside this list, like messaging.
  ...PRICING_SCHEMA_CHANGES,
  // Local formats and time zones (issue 522): kept beside this list, like messaging.
  ...LOCALE_SCHEMA_CHANGES,
  // Booking (issue 371): kept beside this list, like messaging.
  ...BOOKING_SCHEMA_CHANGES,
  // AI features (issue 1122): kept beside this list, like messaging.
  ...AI_SCHEMA_CHANGES,
];
