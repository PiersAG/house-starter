// The table of the background job queue (app-business-core issue 786), re-exported by
// lib/schema.ts (through lib/capability-schemas.ts), which stays the one schema module
// everything reads. Pure table definition. DDL: lib/jobs/sql.ts.

import "server-only";

import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * CATALOG. One piece of work to do after the answer has gone: an email, a notice, a report.
 * `payload` is sealed at rest (lib/jobs/seal.ts) because it can carry a sign-in or a
 * private link. `idempotencyKey` is unique: a second request with the same key gets the
 * first job back, never a second job (Matt Murphy #256). `status` is "queued", "running",
 * "done" or "failed" (failed for good, after `maxAttempts` tries). `runAfter` is when it
 * may next run; `lockedUntil` is when a run that has not finished counts as lost. Written
 * only by lib/jobs/queue.ts and lib/jobs/runner.ts.
 */
export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  idempotencyKey: text("idempotency_key").unique(),
  userId: text("user_id"),
  payload: text("payload").notNull(),
  status: text("status", { enum: ["queued", "running", "done", "failed"] })
    .notNull()
    .default("queued"),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull(),
  runAfter: integer("run_after", { mode: "timestamp" }).notNull(),
  lockedUntil: integer("locked_until", { mode: "timestamp" }),
  lastError: text("last_error"),
  notify: integer("notify", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  finishedAt: integer("finished_at", { mode: "timestamp" }),
});

export type JobRow = typeof jobs.$inferSelect;
export type JobStatus = JobRow["status"];
