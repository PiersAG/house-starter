// POST /api/messages/contact-link — the owner makes the workspace's contact link
// (comms spec C7, app-business-core issue 402): a client who has it can start a conversation.
// Refused while comms.client_can_initiate is off. Sharing it is the owner's own act.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { verifyCsrf } from "@/lib/csrf";
import { getTenantDb } from "@/lib/tenant-context";
import { enforcePaidApi } from "@/lib/billing/enforce";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { commsFailure, ownerContext } from "@/lib/comms/route-context";
import { contactLink } from "@/lib/comms/service";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";
const ROUTE = "/api/messages/contact-link";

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
  const unpaid = await enforcePaidApi(catalogDb, ctx.userId, "/api/messages/threads");
  if (unpaid) return unpaid;
  try {
    const url = await contactLink({ catalog: catalogDb, tenant: await getTenantDb(), tenantId: ctx.tenantId, origin: ctx.origin });
    return NextResponse.json({ url });
  } catch (err) {
    return commsFailure(err, ROUTE, "We couldn't make the link. Please try again in a minute.");
  }
}

export const POST = withRequestLog(ROUTE, withRouteLimit("messages.write", handlePOST, { account: sessionAccount }));
