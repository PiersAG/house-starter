// POST /api/payments/requests/[id]/link — the owner makes a payment link for one due
// request (app-business-core issue 401; billing-gap-fill-spec W3.3). Sending it is the owner's
// own act: the link is shown to the owner to copy and send. Nothing here emails, chases
// or reminds (W4.3). Refused while billing.payment_requests_enabled is off.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { verifyCsrf } from "@/lib/csrf";
import { getTenantDb } from "@/lib/tenant-context";
import { enforcePaidApi } from "@/lib/billing/enforce";
import { getSetting } from "@/lib/settings/resolver";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { ownerContext, paymentsFailure } from "@/lib/payments/route-context";
import { makeLink } from "@/lib/payments/service";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";
const ROUTE = "/api/payments/requests/[id]/link";
const ID = /^[0-9a-f-]{36}$/;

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
  const unpaid = await enforcePaidApi(catalogDb, ctx.userId, "/api/payments/requests");
  if (unpaid) return unpaid;
  const { id } = await context.params;
  if (!ID.test(id)) return NextResponse.json({ error: "That payment request does not exist." }, { status: 404 });
  const tenant = await getTenantDb();
  try {
    const url = await makeLink({
      catalog: catalogDb,
      tenant,
      tenantId: ctx.tenantId,
      origin: ctx.origin,
      requestId: id,
      enabled: await getSetting({ tenant, catalog: catalogDb }, "billing.payment_requests_enabled"),
    });
    return NextResponse.json({ url });
  } catch (err) {
    return paymentsFailure(err, ROUTE, "We couldn't make the payment link. Please try again in a minute.");
  }
}

export const POST = withRequestLog(ROUTE, withRouteLimit("payments.write", handlePOST, { account: sessionAccount }));
