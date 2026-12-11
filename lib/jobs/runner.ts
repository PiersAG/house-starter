// The queue's worker (app-business-core issue 786; spec wiki/specs/background-jobs-spec.md
// in app-business-core). runDueJobs() takes the jobs that are due, runs each, and records
// what happened:
//
//   • done        → `done`; if the person asked to be told, an email says so (Matt Murphy #256).
//   • failed try  → logged (Matt Murphy #176: "log every failed job"), then `queued` again
//                   after a wait that doubles each time (lib/jobs/backoff.ts; #256: "retries
//                   with exponential backoff").
//   • last try, or PermanentJobError → `failed` for good: written to the error log (and to
//                   Sentry when error tracking is on), and when failures in the last hour
//                   reach the limit, an alert (#176: "alert when a failure spikes") — the
//                   error log's alert line, and /api/health's `jobs` check goes red.
//
// Claiming a job is one conditional UPDATE, so two servers running the queue at once never
// run the same job twice; a job whose server stopped mid-run is taken again once its lease
// (`leaseSeconds`) has passed. At most `concurrency` jobs of one kind run at once across every
// server, so expensive calls are spread out instead of all made at once (#278, #317).
//
// Never throws: it runs after an answer has gone, where nobody could see the error.

import "server-only";

import { and, asc, count, eq, gte, lte, or, sql } from "drizzle-orm";
import { jobsConfig, type JobsConfig } from "@/config/jobs";
import { jobs, type JobRow } from "@/lib/jobs/schema";
import { jobKind, PermanentJobError, type JobKind } from "@/lib/jobs/registry";
import { openPayload } from "@/lib/jobs/seal";
import { retryDelaySeconds } from "@/lib/jobs/backoff";
import { sendDoneNotice } from "@/lib/jobs/notice";
import { logEvent } from "@/lib/observability/log";
import { recordError } from "@/lib/observability/error-log";
import type { AppDatabase } from "@/lib/users";
import "@/lib/jobs/kinds";

export interface RunReport {
  /** Jobs that finished this run. */
  done: number;
  /** Tries that failed and will be tried again. */
  retried: number;
  /** Jobs that failed for good this run. */
  failed: number;
  /** Due jobs left for a later run (their kind was busy, or the batch was full). */
  skipped: number;
  /** True when this run raised the failure-spike alert. */
  spike: boolean;
}

export interface RunOptions {
  now?: () => Date;
  config?: JobsConfig;
  random?: () => number;
}

const seconds = (d: Date, s: number) => new Date(d.getTime() + s * 1000);

/** The short, fixed form of a failure kept on the job: never a payload, at most 300 characters. */
function failureText(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return raw.replace(/\s+/g, " ").slice(0, 300);
}

async function withTimeLimit(work: Promise<void>, limitSeconds: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the job ran longer than ${limitSeconds} seconds`)), limitSeconds * 1000);
  });
  try {
    await Promise.race([work, limit]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Jobs due now: waiting and due, or running with a lease that has passed (a lost run). */
async function dueJobs(db: AppDatabase, now: Date, limit: number): Promise<JobRow[]> {
  return db
    .select()
    .from(jobs)
    .where(
      or(
        and(eq(jobs.status, "queued"), lte(jobs.runAfter, now)),
        and(eq(jobs.status, "running"), lte(jobs.lockedUntil, now)),
      ),
    )
    // Timestamps are whole seconds: the row order breaks a tie, so jobs run in the order made.
    .orderBy(asc(jobs.runAfter), asc(jobs.createdAt), asc(sql`rowid`))
    .limit(limit)
    .all();
}

async function runningCount(db: AppDatabase, kind: string, now: Date): Promise<number> {
  const rows = await db
    .select({ n: count() })
    .from(jobs)
    .where(and(eq(jobs.kind, kind), eq(jobs.status, "running"), gte(jobs.lockedUntil, now)))
    .all();
  return rows[0]?.n ?? 0;
}

/** Take the job for this run. False when another run took it first. */
async function claim(db: AppDatabase, job: JobRow, now: Date, config: JobsConfig): Promise<boolean> {
  const result = await db
    .update(jobs)
    .set({ status: "running", attempts: job.attempts + 1, lockedUntil: seconds(now, config.leaseSeconds), updatedAt: now })
    .where(
      and(
        eq(jobs.id, job.id),
        eq(jobs.attempts, job.attempts),
        or(
          and(eq(jobs.status, "queued"), lte(jobs.runAfter, now)),
          and(eq(jobs.status, "running"), lte(jobs.lockedUntil, now)),
        ),
      ),
    )
    .run();
  return result.rowsAffected === 1;
}

/** Failures for good inside the spike window. */
export async function failedJobsSince(db: AppDatabase, since: Date): Promise<number> {
  const rows = await db
    .select({ n: count() })
    .from(jobs)
    .where(and(eq(jobs.status, "failed"), gte(jobs.finishedAt, since)))
    .all();
  return rows[0]?.n ?? 0;
}

type Outcome = "done" | "retried" | "failed";

async function runOne(db: AppDatabase, job: JobRow, def: JobKind | null, now: Date, opts: Required<RunOptions>): Promise<Outcome> {
  const attempt = job.attempts + 1;
  const base = { event: "job.failed", fields: { job: job.id, kind: job.kind, attempt } } as const;
  try {
    if (!def) throw new PermanentJobError(`no job kind "${job.kind}" is registered`);
    const payload = openPayload(job.id, job.payload);
    await withTimeLimit(def.run(payload, { db, jobId: job.id, userId: job.userId, attempt, now }), def.maxRunSeconds);
  } catch (err) {
    const text = failureText(err);
    const final = err instanceof PermanentJobError || attempt >= job.maxAttempts;
    const finishedAt = opts.now();
    if (final) {
      await db
        .update(jobs)
        .set({ status: "failed", lockedUntil: null, lastError: text, finishedAt, updatedAt: finishedAt })
        .where(eq(jobs.id, job.id))
        .run();
      logEvent({ level: "error", ...base, fields: { ...base.fields, final: true, error: text } });
      await recordError({
        message: `jobs: a ${job.kind} job failed for good after ${attempt} tries`,
        route: "jobs",
        level: "error",
        context: { kind: "job_failed", job: job.id, jobKind: job.kind, attempts: attempt, error: text },
      });
      return "failed";
    }
    const wait = retryDelaySeconds(attempt, opts.config, opts.random);
    await db
      .update(jobs)
      .set({ status: "queued", lockedUntil: null, lastError: text, runAfter: seconds(finishedAt, wait), updatedAt: finishedAt })
      .where(eq(jobs.id, job.id))
      .run();
    logEvent({ level: "warn", ...base, fields: { ...base.fields, final: false, retryInSeconds: wait, error: text } });
    return "retried";
  }
  const finishedAt = opts.now();
  await db
    .update(jobs)
    .set({ status: "done", lockedUntil: null, lastError: null, finishedAt, updatedAt: finishedAt })
    .where(eq(jobs.id, job.id))
    .run();
  if (job.notify && job.userId && def?.doneNotice) {
    try {
      await sendDoneNotice(db, job.userId, job.id, def.doneNotice);
    } catch (err) {
      // The work is done; only the notice failed. Logged, and the run goes on.
      logEvent({ level: "error", event: "job.notice_failed", fields: { job: job.id, kind: job.kind, error: failureText(err) } });
    }
  }
  return "done";
}

/** Run the jobs that are due. Never throws: a failure is logged and the run ends. */
export async function runDueJobs(db: AppDatabase, options: RunOptions = {}): Promise<RunReport> {
  const opts: Required<RunOptions> = {
    now: options.now ?? (() => new Date()),
    config: options.config ?? jobsConfig,
    random: options.random ?? Math.random,
  };
  const report: RunReport = { done: 0, retried: 0, failed: 0, skipped: 0, spike: false };
  if (!opts.config.enabled) return report;
  try {
    const now = opts.now();
    const due = await dueJobs(db, now, opts.config.batchSize);
    const busy = new Map<string, number>();
    for (const job of due) {
      const def = jobKind(job.kind);
      if (def) {
        const running = busy.get(job.kind) ?? (await runningCount(db, job.kind, now));
        if (running >= def.concurrency) {
          report.skipped++;
          continue;
        }
        busy.set(job.kind, running + 1);
      }
      if (!(await claim(db, job, now, opts.config))) {
        report.skipped++;
        continue;
      }
      const outcome = await runOne(db, job, def, opts.now(), opts);
      if (def) busy.set(job.kind, (busy.get(job.kind) ?? 1) - 1);
      report[outcome]++;
    }
    if (report.failed > 0) report.spike = await alertOnSpike(db, opts.now(), opts.config);
  } catch (err) {
    await recordError({
      message: "jobs: the queue could not run",
      stack: err instanceof Error ? (err.stack ?? err.message) : String(err),
      route: "jobs",
      level: "error",
    });
  }
  return report;
}

/** Raise the alert when failures for good inside the window reach the limit. */
async function alertOnSpike(db: AppDatabase, now: Date, config: JobsConfig): Promise<boolean> {
  const since = new Date(now.getTime() - config.failureSpike.windowMinutes * 60_000);
  const failed = await failedJobsSince(db, since);
  if (failed < config.failureSpike.threshold) return false;
  logEvent({ level: "error", event: "jobs.failure_spike", fields: { failed, windowMinutes: config.failureSpike.windowMinutes } });
  await recordError({
    message: `jobs: ${failed} jobs failed for good in the last ${config.failureSpike.windowMinutes} minutes`,
    route: "jobs",
    level: "error",
    context: { kind: "job_failure_spike", failed, windowMinutes: config.failureSpike.windowMinutes },
  });
  return true;
}

/**
 * The `jobs` check of /api/health. Not ok when failures for good in the spike window reach
 * the limit, or when a job has waited more than a day past its time (nothing is running the
 * queue: the daily sweep is not being called). Null when the queue is off.
 */
export async function jobsHealth(db: AppDatabase, now: Date = new Date(), config: JobsConfig = jobsConfig): Promise<{ ok: boolean; detail: string } | null> {
  if (!config.enabled) return null;
  const failed = await failedJobsSince(db, new Date(now.getTime() - config.failureSpike.windowMinutes * 60_000));
  if (failed >= config.failureSpike.threshold) return { ok: false, detail: "background jobs failing" };
  const stale = await db
    .select({ n: count() })
    .from(jobs)
    .where(and(eq(jobs.status, "queued"), lte(jobs.runAfter, new Date(now.getTime() - 26 * 3_600_000))))
    .all();
  if ((stale[0]?.n ?? 0) > 0) return { ok: false, detail: "background jobs not running" };
  return { ok: true, detail: "background jobs running" };
}
