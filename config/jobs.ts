// Background jobs (app-business-core issue 786; wiki/specs/background-jobs-spec.md in
// app-business-core). The ONLY file a per-app build edits to switch the job queue off or
// to change its limits.
//
// A PER-APP SWITCH, like `error_tracking` (config/error-tracking.ts): not a capability in
// the capability model's sense (it owns no pages, menu entries or settings), but tested in
// both states the same way — CI flips it with
// `node scripts/set-flag.mjs --flag background_jobs --state on|off`
// (ci.yml `jobs-matrix`).
//
// ON (the template default): work that is not the answer — emails, notices, reports, slow
// or outside calls — is written to the `jobs` table and run AFTER the response is sent
// (Next.js `after`), so the person is answered at once (Matt Murphy #176, #256, #326). A
// job that fails is tried again later, each wait longer than the one before
// (`retryBaseSeconds` doubling up to `retryMaxSeconds`), up to `maxAttempts` tries; every
// failed try is logged, and /api/health turns red when more than `failureSpike.threshold`
// jobs fail for good inside `failureSpike.windowMinutes` (lib/jobs/runner.ts). Jobs still
// waiting are picked up by the next request's after-work and by the daily sweep
// (/api/cron/jobs, vercel.json).
//
// OFF: every job runs inside the request, as before the queue existed — its failure is the
// caller's failure — and /api/cron/jobs and /api/jobs/[id] answer 404.
//
// No outside service: the queue is a table in the app's own catalog database, so the switch
// needs no account and no key. Payloads are sealed at rest (they can carry a sign-in or a
// private link) with the app's secret-box key (lib/crypto/secret-box.ts). Job rows are
// deleted 30 days after they were last touched (config/personal-data-jobs.ts, by the daily
// retention job).

export interface JobsConfig {
  /** The switch. Off: every job runs inside the request. */
  enabled: boolean;
  /** Tries before a job fails for good (the first run counts as one). */
  maxAttempts: number;
  /** The wait before the second try; each later wait doubles. */
  retryBaseSeconds: number;
  /** The longest wait between two tries. */
  retryMaxSeconds: number;
  /** A job claimed but not finished within this is taken as lost and run again. */
  leaseSeconds: number;
  /** Jobs one run of the queue takes at most (a request's after-work, the daily sweep). */
  batchSize: number;
  /**
   * The longest one job may run. A Vercel function stops at its time limit (60 seconds by
   * default), so a job kind that needs longer cannot run here: it needs a persistent
   * server (Matt Murphy #277), a CEO decision (spec §5). tests/unit/jobs-config.test.ts
   * refuses a job kind that declares more.
   */
  maxRunSeconds: number;
  /** "Alert when a failure spikes" (Matt Murphy #176). */
  failureSpike: { windowMinutes: number; threshold: number };
}

export const jobsConfig: JobsConfig = {
  enabled: true,
  maxAttempts: 5,
  retryBaseSeconds: 30,
  retryMaxSeconds: 6 * 60 * 60,
  leaseSeconds: 120,
  batchSize: 10,
  maxRunSeconds: 50,
  failureSpike: { windowMinutes: 60, threshold: 5 },
};
