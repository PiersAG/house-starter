// The DDL of the AI usage table (app-business-core issue 1122), kept beside the code that uses
// it and appended to the catalog migration in lib/migrate.ts through lib/capability-sql.ts.
// Idempotent. Kept in sync with lib/ai/schema.ts.

export const AI_CATALOG_SQL = `
CREATE TABLE IF NOT EXISTS ai_usage (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  feature TEXT NOT NULL,
  model TEXT NOT NULL,
  records INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_micros INTEGER NOT NULL,
  settled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS ai_usage_user_idx ON ai_usage(user_id, created_at);
CREATE INDEX IF NOT EXISTS ai_usage_created_idx ON ai_usage(created_at);
`;
