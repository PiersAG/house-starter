// POST /api/messages/threads — the owner starts a conversation with a client
// (app-business-core issue 402; comms spec C1): the client's name (restricted, Matt Murphy
// #35), an optional email and the first message, stored in the owner's own database. The
// client is emailed a notice — never the message — only when their preferences allow it.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { verifyCsrf } from "@/lib/csrf";
import { getTenantDb } from "@/lib/tenant-context";
import { enforcePaidApi } from "@/lib/billing/enforce";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { getAppName } from "@/lib/branding";
import { commsFailure, jsonBody, ownerContext, reporter } from "@/lib/comms/route-context";
import { startThread } from "@/lib/comms/service";
import { appMailer } from "@/lib/comms/notify";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";
const ROUTE = "/api/messages/threads";

async function handlePOST(request: Request): Promise<Response> {
  // Off capability: absent, before anything else runs (capability-model-spec R2).
  const off = requireCapabilityForPath(new URL(request.url).pathname);
  if (off) return off;
  const session = await auth();
  const ctx = await ownerContext(request, session);
  if (ctx instanceof Response) return ctx;
  // This session's request token, from the app's own origin (lib/csrf.ts, issue 353).
  const forged = verifyCsrf(request, session);
  if (forged) return forged;
  const unpaid = await enforcePaidApi(catalogDb, ctx.userId, ROUTE);
  if (unpaid) return unpaid;
  const body = await jsonBody(request);
  if (!body) return NextResponse.json({ error: "Send the conversation's details as JSON." }, { status: 400 });
  try {
    const result = await startThread(
      {
        catalog: catalogDb,
        tenant: await getTenantDb(),
        tenantId: ctx.tenantId,
        origin: ctx.origin,
        appName: await getAppName(),
        mailer: appMailer,
        report: reporter(ROUTE, "POST"),
      },
      { clientName: body.clientName, clientEmail: body.clientEmail, body: body.body },
    );
    return NextResponse.json({ id: result.id, emailed: result.emailed }, { status: 201 });
  } catch (err) {
    return commsFailure(err, ROUTE, "We couldn't start the conversation. Please try again in a minute.");
  }
}

export const POST = withRequestLog(ROUTE, withRouteLimit("messages.write", handlePOST, { account: sessionAccount }));
