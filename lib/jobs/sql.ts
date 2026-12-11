// The DDL of the background job queue (app-business-core issue 786), kept beside the code
// that uses it and appended to the catalog migration in lib/migrate.ts. Idempotent, like
// the rest of the migration. Kept in sync with lib/jobs/schema.ts (jobs).
//
// CATALOG (control plane): one queue for the whole app, so one sweep finds every waiting
// job without opening each customer's database. A job that works on one customer's data
// names its account (`user_id`), and the job opens that customer's database itself.

export const JOBS_CATALOG_SQL = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  user_id TEXT,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  run_after INTEGER NOT NULL,
  locked_until INTEGER,
  last_error TEXT,
  notify INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  finished_at INTEGER
);

CREATE INDEX IF NOT EXISTS jobs_due_idx ON jobs(status, run_after);
CREATE INDEX IF NOT EXISTS jobs_user_idx ON jobs(user_id);
CREATE INDEX IF NOT EXISTS jobs_finished_idx ON jobs(status, finished_at);
`;
