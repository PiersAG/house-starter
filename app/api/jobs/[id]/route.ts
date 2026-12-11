// GET /api/jobs/[id] — one of the signed-in person's background jobs: is it still waiting,
// running, done or failed (app-business-core issue 786; Matt Murphy step 256: "create a job
// record, return a job ID immediately"). A page that started slow work — an export, a
// report — gets the job's id at once and can show its progress from here, while the person
// carries on; they are also emailed when it is done, if they asked.
//
// Off (config/jobs.ts) → 404 before anything else. Only the person the job works for can
// read it: the lookup itself is limited to their account (lib/jobs/queue.ts), and another
// person's id answers exactly like an id that does not exist (404). The answer carries the
// job's state, never its payload.

import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { jobsConfig } from "@/config/jobs";
import { jobForAccount } from "@/lib/jobs/queue";
import { loadOwned, notOwnedResponse } from "@/lib/ownership";
import { defineDto, dtoJson } from "@/lib/dto";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const JobResponse = defineDto({
  job: z.object({
    id: z.string(),
    kind: z.string(),
    status: z.enum(["queued", "running", "done", "failed"]),
    attempts: z.number(),
    createdAt: z.string(),
    finishedAt: z.string().nullable(),
  }),
});

async function handleGET(_request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  if (!jobsConfig.enabled) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
  const { id } = await context.params;
  if (!JOB_ID.test(id)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  try {
    const job = await loadOwned(session, () => jobForAccount(catalogDb, userId, id));
    return dtoJson(JobResponse, {
      job: {
        id: job.id,
        kind: job.kind,
        status: job.status,
        attempts: job.attempts,
        createdAt: job.createdAt.toISOString(),
        finishedAt: job.finishedAt ? job.finishedAt.toISOString() : null,
      },
    });
  } catch (err) {
    const notOwned = notOwnedResponse(err);
    if (notOwned) return notOwned;
    throw err;
  }
}

export const GET = withRequestLog("/api/jobs/[id]", withRouteLimit("jobs.status", handleGET, { account: sessionAccount }));
