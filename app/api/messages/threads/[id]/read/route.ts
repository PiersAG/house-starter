// POST /api/messages/threads/[id]/read — the owner has read a conversation (comms spec C4,
// app-business-core issue 402). In the caller's own database, from the session.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { getTenantDb } from "@/lib/tenant-context";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { THREAD_ID, commsFailure, ownerContext } from "@/lib/comms/route-context";
import { ownerRead } from "@/lib/comms/service";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";
const ROUTE = "/api/messages/threads/[id]/read";

async function handlePOST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  // Off capability: absent, before anything else runs (capability-model-spec R2).
  const off = requireCapabilityForPath(new URL(request.url).pathname);
  if (off) return off;
  const session = await auth();
  const ctx = await ownerContext(request, session);
  if (ctx instanceof Response) return ctx;
  // This session's request token, from the app's own origin (lib/csrf.ts, issue 353).
  const forged = verifyCsrf(request, session);
  if (forged) return forged;
  const { id } = await context.params;
  if (!THREAD_ID.test(id)) return NextResponse.json({ error: "That conversation does not exist." }, { status: 404 });
  try {
    await ownerRead({ tenant: await getTenantDb() }, id);
    return NextResponse.json({ read: true });
  } catch (err) {
    return commsFailure(err, ROUTE, "Something went wrong. Please try again in a minute.");
  }
}

export const POST = withRequestLog(ROUTE, withRouteLimit("messages.write", handlePOST, { account: sessionAccount }));
