// POST /api/messages/threads/[id]/link — the owner copies a private link to one
// conversation, to send by hand (comms spec C5, app-business-core issue 402): for a client with
// no email, or who turned email off. Sending it is the owner's own act; nothing here emails.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { verifyCsrf } from "@/lib/csrf";
import { getTenantDb } from "@/lib/tenant-context";
import { enforcePaidApi } from "@/lib/billing/enforce";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { THREAD_ID, commsFailure, ownerContext } from "@/lib/comms/route-context";
import { threadLink } from "@/lib/comms/service";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";
const ROUTE = "/api/messages/threads/[id]/link";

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
  const unpaid = await enforcePaidApi(catalogDb, ctx.userId, "/api/messages/threads");
  if (unpaid) return unpaid;
  const { id } = await context.params;
  if (!THREAD_ID.test(id)) return NextResponse.json({ error: "That conversation does not exist." }, { status: 404 });
  try {
    const url = await threadLink({ catalog: catalogDb, tenant: await getTenantDb(), tenantId: ctx.tenantId, origin: ctx.origin }, id);
    return NextResponse.json({ url });
  } catch (err) {
    return commsFailure(err, ROUTE, "We couldn't make the link. Please try again in a minute.");
  }
}

export const POST = withRequestLog(ROUTE, withRouteLimit("messages.write", handlePOST, { account: sessionAccount }));
