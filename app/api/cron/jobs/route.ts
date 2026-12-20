// GET /api/cron/jobs — the background job queue's daily sweep (app-business-core issue 786).
// Jobs normally run straight after the request that made them (lib/jobs/schedule.ts), and
// jobs waiting for a retry are run by the next request's after-work. This sweep runs
// whatever is still due when the app has had no traffic, so a retry is never left waiting
// for a visitor. Called once a day by Vercel's scheduler (vercel.json `crons`; the free plan
// allows one run a day per schedule — on the paid plan the schedule can be every few
// minutes), which sends `Authorization: Bearer <CRON_SECRET>`.
//
// Off (config/jobs.ts) → 404. Refused without the right secret (401), and when CRON_SECRET
// is not set (503); /api/health's `jobs` check turns red when a job has waited more than a
// day past its time, so a sweep that never runs is seen, not silent. Answers counts only.

import { NextResponse } from "next/server";
import { jobsConfig } from "@/config/jobs";
import { catalogDb } from "@/lib/catalog";
import { cronAuthorised } from "@/lib/privacy/cron-auth";
import { readSecret } from "@/lib/secrets";
import { runDueJobs } from "@/lib/jobs/runner";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";

export const runtime = "nodejs";

/** Batches one sweep runs at most, so it stays well inside the function's time limit. */
const SWEEP_BATCHES = 5;

async function handleGET(request: Request): Promise<Response> {
  if (!jobsConfig.enabled) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const secret = readSecret("CRON_SECRET");
  if (!secret) return NextResponse.json({ error: "The job sweep is not configured." }, { status: 503 });
  if (!cronAuthorised(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "Not authorised." }, { status: 401 });
  }
  const total = { done: 0, retried: 0, failed: 0, skipped: 0 };
  for (let i = 0; i < SWEEP_BATCHES; i++) {
    const run = await runDueJobs(catalogDb);
    total.done += run.done;
    total.retried += run.retried;
    total.failed += run.failed;
    total.skipped = run.skipped;
    if (run.done + run.retried + run.failed === 0) break;
  }
  return NextResponse.json(
    { done: total.done, retried: total.retried, failed: total.failed, skipped: total.skipped },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export const GET = withRequestLog("/api/cron/jobs", withRouteLimit("jobs.run", handleGET));
