# Background jobs

The template answers first and works after (app-business-core issue 786). Anything that is
not the answer itself — an email, a notice, a report, a slow or outside call — is a **job**:
written to the `jobs` table in the catalog database and run once the response has gone.

## How a job runs

1. A request calls `submitJob()` (`lib/jobs/queue.ts`), or `queueEmail()` for an email
   (`lib/jobs/email.ts`). The job is written and its id returned straight away.
2. Next.js `after()` runs the queue once the answer has been sent (`lib/jobs/schedule.ts`).
3. The runner (`lib/jobs/runner.ts`) claims each due job with one conditional update, so two
   servers never run the same job, and runs it inside its kind's time limit.
4. **Done:** the job is marked done; if it was submitted with `notify`, the person is
   emailed (the kind's `doneNotice`), once.
5. **Failed try:** logged (`job.failed`, level warn), and the job waits before its next try:
   `retryBaseSeconds`, doubling each try, up to `retryMaxSeconds`, half of each wait random.
6. **Last try, or `PermanentJobError`:** the job is `failed` for good: an error record (and a
   Sentry event when error tracking is on). When `failureSpike.threshold` jobs fail for good
   within `failureSpike.windowMinutes`, the spike alert is recorded and `/api/health`'s
   `jobs` check fails (503), so the uptime prober raises it.
7. Jobs still due — retries, or jobs whose server stopped mid-run (their lease passed) — are
   run by the next request's after-work and by the daily sweep, `/api/cron/jobs`
   (`vercel.json`, called with `CRON_SECRET`). `/api/health` fails when a job has waited more
   than a day past its time, which means nothing is running the queue.

Job rows are deleted 30 days after they were last touched (the retention job) and when the
account they belong to is erased.

## Adding a job kind

```ts
// lib/reports/export-job.ts
import "server-only";
import { registerJobKind } from "@/lib/jobs/registry";

export const exportJob = registerJobKind<{ month: string }>({
  kind: "report.export",
  maxRunSeconds: 40, // at most config/jobs.ts maxRunSeconds
  concurrency: 2, // at most two exports at once, across every server
  doneNotice: { what: "Your export", path: "/dashboard/reports" },
  async run({ month }, { userId }) {
    // build the report for `userId`, store it where the page can read it
  },
});
```

Import the module from `lib/jobs/kinds.ts`. The route then does one thing:

```ts
const job = await submitJob(catalogDb, {
  kind: "report.export",
  payload: { month },
  key: request.headers.get("idempotency-key"), // the same key returns the same job
  userId: session.user.id,
  notify: true,
});
return NextResponse.json({ jobId: job.id }, { status: 202 });
```

The page shows progress from `GET /api/jobs/[id]` (the person's own jobs only).

Payloads must be plain JSON and are sealed at rest with the app's secret-box key
(`lib/jobs/seal.ts`), because an email's payload can hold a sign-in or a private link.

## The switch

`config/jobs.ts` `enabled` (on in the template). Off: every job runs inside the request, as
before the queue, and `/api/cron/jobs` and `/api/jobs/[id]` answer 404. CI runs the unit
suite in both states (`jobs-matrix`).

## Limits on the free hosting plan

Vercel's free plan runs a scheduled call at most once a day, so the sweep is daily; retries
otherwise run on the next request. On the paid plan the sweep's schedule in `vercel.json` can
be every few minutes. A job kind must finish inside one function's time limit
(`maxRunSeconds`, tested by `tests/unit/jobs-config.test.ts`): work that cannot needs a
persistent server, which is a decision for the factory's owner, not a longer limit.
