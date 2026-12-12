// POST /api/bookings/[id] — the owner acts on one booking (app-business-core issue 371; booking
// spec C2, D2, D4, E2): approve or decline a request, cancel a booking (a paid one is paid back
// in full), cancel a whole class session (every seat paid back, policy 7), or try a due refund
// again. The booking is looked up in the caller's own database, from the session.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { verifyCsrf } from "@/lib/csrf";
import { getTenantDb } from "@/lib/tenant-context";
import { enforcePaidApi } from "@/lib/billing/enforce";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { BOOKING_ID, bookingDeps, bookingFailure, jsonBody, ownerContext } from "@/lib/booking/route-context";
import { ownerAct } from "@/lib/booking/owner";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";
const ROUTE = "/api/bookings/[id]";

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
  const unpaid = await enforcePaidApi(catalogDb, ctx.userId, "/api/bookings");
  if (unpaid) return unpaid;
  const { id } = await context.params;
  if (!BOOKING_ID.test(id)) return NextResponse.json({ error: "That booking does not exist." }, { status: 404 });
  const body = await jsonBody(request);
  if (!body) return NextResponse.json({ error: "Send the action as JSON." }, { status: 400 });
  // The owner's own workspace database: another workspace's booking is not in it at all.
  const tenant = await getTenantDb();
  try {
    await ownerAct(await bookingDeps(ctx.tenantId, tenant, ctx.origin, ROUTE, "POST"), id, body.action);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return bookingFailure(err, ROUTE, "We couldn't change the booking just now. Please try again in a minute.");
  }
}

export const POST = withRequestLog(ROUTE, withRouteLimit("bookings.write", handlePOST, { account: sessionAccount }));
