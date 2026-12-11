// The background job queue's front door (app-business-core issue 786; spec
// wiki/specs/background-jobs-spec.md in app-business-core).
//
// "Never do heavy processing in the request cycle … your API does one thing: create a job
// record, return a job ID immediately" (Matt Murphy #256). A request calls submitJob(): with
// the queue on (config/jobs.ts) it writes the job, asks for the queue to run after the
// answer has gone (lib/jobs/schedule.ts), and returns the job's id at once. With the queue
// off, the job runs inside the request, as before the queue existed.
//
// "Attach a unique key to every request; before creating a new job check if that key
// exists; if it does return the existing job" (Matt Murphy #256): `key` is that unique key.
// It is stored only as a hash, scoped to the job kind and the account, so one account's key
// can neither find nor block another's job.

import "server-only";

import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { jobsConfig, type JobsConfig } from "@/config/jobs";
import { jobs, type JobStatus } from "@/lib/jobs/schema";
import { jobKind } from "@/lib/jobs/registry";
import { openPayload, sealPayload, type JsonObject } from "@/lib/jobs/seal";
import { scheduleQueueRun } from "@/lib/jobs/schedule";
import type { AppDatabase } from "@/lib/users";

export interface JobInput {
  kind: string;
  payload: JsonObject;
  /** The request's unique key: a second submit with the same key returns the first job. */
  key?: string | null;
  /** The account the job works for (it may read the job's state), or null for the app's own. */
  userId?: string | null;
  /** Tell the person by email when the job is done (the kind's `doneNotice`). */
  notify?: boolean;
  /** Do not run before this many seconds from now. */
  delaySeconds?: number;
}

export interface SubmittedJob {
  /** The job's id: what the request answers with. */
  id: string;
  status: JobStatus;
  /** True when the key named a job that already existed. */
  existing: boolean;
  /** True when the queue is off and the job already ran inside this request. */
  ranInline: boolean;
}

/** The stored form of a request's key: a hash, scoped to the kind and the account. */
export function jobKeyHash(kind: string, userId: string | null | undefined, key: string): string {
  return createHash("sha256").update(`jobs:key:v1\n${kind}\n${userId ?? "-"}\n${key}`).digest("hex");
}

function kindOf(name: string) {
  const def = jobKind(name);
  if (!def) throw new Error(`lib/jobs: no job kind "${name}" is registered (lib/jobs/kinds.ts).`);
  return def;
}

/** Write a job to the queue (or find the one its key already made). Does not run it. */
export async function enqueueJob(
  db: AppDatabase,
  input: JobInput,
  now: Date = new Date(),
  config: Pick<JobsConfig, "maxAttempts"> = jobsConfig,
): Promise<SubmittedJob> {
  kindOf(input.kind);
  const keyHash = input.key ? jobKeyHash(input.kind, input.userId, input.key) : null;
  if (keyHash) {
    const found = await findByKey(db, keyHash);
    if (found) return { ...found, existing: true, ranInline: false };
  }
  const id = crypto.randomUUID();
  const runAfter = new Date(now.getTime() + Math.max(0, input.delaySeconds ?? 0) * 1000);
  const inserted = await db
    .insert(jobs)
    .values({
      id,
      kind: input.kind,
      idempotencyKey: keyHash,
      userId: input.userId ?? null,
      payload: sealPayload(id, input.payload),
      status: "queued",
      attempts: 0,
      maxAttempts: config.maxAttempts,
      runAfter,
      notify: input.notify === true,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: jobs.id })
    .all();
  if (inserted.length === 0 && keyHash) {
    // Two requests with one key at the same moment: the other one's job wins.
    const found = await findByKey(db, keyHash);
    if (found) return { ...found, existing: true, ranInline: false };
  }
  if (inserted.length === 0) throw new Error("lib/jobs: the job could not be written.");
  return { id, status: "queued", existing: false, ranInline: false };
}

async function findByKey(db: AppDatabase, keyHash: string): Promise<{ id: string; status: JobStatus } | null> {
  const rows = await db
    .select({ id: jobs.id, status: jobs.status })
    .from(jobs)
    .where(eq(jobs.idempotencyKey, keyHash))
    .limit(1)
    .all();
  return rows[0] ?? null;
}

/**
 * Hand work to the queue. On: the job is written and its id returned straight away; it runs
 * after the answer has gone. Off: it runs now, inside the request, and its failure is the
 * caller's failure (the behaviour before the queue).
 */
export async function submitJob(
  db: AppDatabase,
  input: JobInput,
  options: { now?: Date; config?: Pick<JobsConfig, "enabled" | "maxAttempts"> } = {},
): Promise<SubmittedJob> {
  const config = options.config ?? jobsConfig;
  const now = options.now ?? new Date();
  const def = kindOf(input.kind);
  if (!config.enabled) {
    const id = crypto.randomUUID();
    await def.run(input.payload, { db, jobId: id, userId: input.userId ?? null, attempt: 1, now });
    return { id, status: "done", existing: false, ranInline: true };
  }
  const job = await enqueueJob(db, input, now, config);
  if (!job.existing) scheduleQueueRun(db);
  return job;
}

export interface JobView {
  id: string;
  kind: string;
  status: JobStatus;
  attempts: number;
  createdAt: Date;
  finishedAt: Date | null;
}

/**
 * One job's state, for the account it works for only. The query itself is limited to the
 * caller's account: the queue sits in the shared catalog, so a workspace owner "owning every
 * record in their own database" (lib/ownership.ts) must not reach another account's job.
 */
export async function jobForAccount(db: AppDatabase, userId: string, id: string): Promise<(JobView & { ownerId: string }) | null> {
  const rows = await db
    .select({
      id: jobs.id,
      kind: jobs.kind,
      status: jobs.status,
      attempts: jobs.attempts,
      createdAt: jobs.createdAt,
      finishedAt: jobs.finishedAt,
      userId: jobs.userId,
    })
    .from(jobs)
    .where(and(eq(jobs.id, id), eq(jobs.userId, userId)))
    .limit(1)
    .all();
  const row = rows[0];
  if (!row || row.userId === null) return null;
  const { userId: owner, ...view } = row;
  return { ...view, ownerId: owner };
}

/** The job's payload, opened (the runner's and the tests' read). */
export async function jobPayload(db: AppDatabase, id: string): Promise<JsonObject | null> {
  const rows = await db.select({ payload: jobs.payload }).from(jobs).where(eq(jobs.id, id)).limit(1).all();
  return rows[0] ? openPayload(id, rows[0].payload) : null;
}
