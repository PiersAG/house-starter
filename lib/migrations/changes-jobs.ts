// The schema change of the background job queue (app-business-core issue 786), spread into
// SCHEMA_CHANGES (lib/migrations/changes.ts) and held by the same tests
// (tests/unit/migration-changes.test.ts). Same rules as every entry there.

import type { SchemaChange } from "@/lib/migrations/changes";

export const JOBS_SCHEMA_CHANGES: SchemaChange[] = [
  {
    id: "0011-jobs-queue",
    date: "2026-12-11",
    plane: "catalog",
    kind: "expand",
    summary:
      "Background jobs (issue 786): the queue of work run after the answer has gone — emails, notices, reports — with its tries, its next run time and its result (lib/jobs/).",
    adds: [
      "index:jobs_due_idx", "index:jobs_finished_idx", "index:jobs_user_idx", "jobs",
      "jobs.attempts", "jobs.created_at", "jobs.finished_at", "jobs.id", "jobs.idempotency_key",
      "jobs.kind", "jobs.last_error", "jobs.locked_until", "jobs.max_attempts", "jobs.notify",
      "jobs.payload", "jobs.run_after", "jobs.status", "jobs.updated_at", "jobs.user_id",
    ],
    reverse:
      "DROP INDEX IF EXISTS jobs_due_idx;\nDROP INDEX IF EXISTS jobs_finished_idx;\nDROP INDEX IF EXISTS jobs_user_idx;\nDROP TABLE IF EXISTS jobs;",
  },
];
