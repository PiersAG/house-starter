// The DDL of the bought-credits table (app-business-core issue 379, credit top-ups), kept
// beside the code that uses it and appended to the catalog migration in lib/migrate.ts.
// Idempotent, like the rest of the migration. Kept in sync with lib/pricing/schema.ts.

export const PRICING_CATALOG_SQL = `
CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS credit_ledger_user_idx ON credit_ledger(user_id);
`;
