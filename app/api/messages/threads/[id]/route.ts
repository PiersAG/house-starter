// POST /api/messages/threads/[id] — the owner writes in a conversation (comms spec C2).
// DELETE /api/messages/threads/[id] — the owner deletes it: its messages, its links and
// the client's saved preferences (C3; a client's erasure request). App-business-core issue 402.
// The conversation is looked up in the caller's own database, from the session.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { verifyCsrf } from "@/lib/csrf";
import { getTenantDb } from "@/lib/tenant-context";
import { enforcePaidApi } from "@/lib/billing/enforce";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { getAppName } from "@/lib/branding";
import { THREAD_ID, commsFailure, jsonBody, ownerContext, reporter } from "@/lib/comms/route-context";
import { ownerWrite, removeThread } from "@/lib/comms/service";
import { appMailer } from "@/lib/comms/notify";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";
const ROUTE = "/api/messages/threads/[id]";
const MISSING = { error: "That conversation does not exist." };

type Ctx = { params: Promise<{ id: string }> };

async function handlePOST(request: Request, context: Ctx): Promise<Response> {
  // Off capability: absent, before anything else runs (capability-model-spec R2).
  const off = requireCapabilityForPath(new URL(request.url).pathname);
  if (off) return off;
  const session = await auth();
  const ctx = await ownerContext(request, session);
  if (ctx instanceof Response) return ctx;
  // This session's request token, from the app's own origin (lib/csrf.ts, issue 353).
  const forged = verifyCsrf(request, session);
  if (forged) return forged;
  const unpaid = await enforcePaidApi(catalogDb, ctx.userId, "/api/messages/threads");
  if (unpaid) return unpaid;
  const { id } = await context.params;
  if (!THREAD_ID.test(id)) return NextResponse.json(MISSING, { status: 404 });
  const body = await jsonBody(request);
  if (!body) return NextResponse.json({ error: "Send the message as JSON." }, { status: 400 });
  try {
    const result = await ownerWrite(
      {
        catalog: catalogDb,
        tenant: await getTenantDb(),
        tenantId: ctx.tenantId,
        origin: ctx.origin,
        appName: await getAppName(),
        mailer: appMailer,
        report: reporter(ROUTE, "POST"),
      },
      id,
      body.body,
    );
    return NextResponse.json({ emailed: result.emailed }, { status: 201 });
  } catch (err) {
    return commsFailure(err, ROUTE, "We couldn't send the message. Please try again in a minute.");
  }
}

async function handleDELETE(request: Request, context: Ctx): Promise<Response> {
  const off = requireCapabilityForPath(new URL(request.url).pathname);
  if (off) return off;
  const session = await auth();
  const ctx = await ownerContext(request, session);
  if (ctx instanceof Response) return ctx;
  const forged = verifyCsrf(request, session);
  if (forged) return forged;
  const { id } = await context.params;
  if (!THREAD_ID.test(id)) return NextResponse.json(MISSING, { status: 404 });
  try {
    await removeThread({ catalog: catalogDb, tenant: await getTenantDb(), tenantId: ctx.tenantId }, id);
    return NextResponse.json({ deleted: true });
  } catch (err) {
    return commsFailure(err, ROUTE, "We couldn't delete the conversation. Please try again in a minute.");
  }
}

export const POST = withRequestLog(ROUTE, withRouteLimit("messages.write", handlePOST, { account: sessionAccount }));
export const DELETE = withRequestLog(ROUTE, withRouteLimit("messages.write", handleDELETE, { account: sessionAccount }));
