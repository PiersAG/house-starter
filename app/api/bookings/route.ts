// POST /api/bookings — the owner books a client in by hand (app-business-core issue 371; booking
// spec E3): confirmed at once, no payment, occupying its time like any other booking (the
// database refuses one that overlaps). In the owner's own workspace, from the session; the time
// is on the owner's own clock (issue 522).

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { verifyCsrf } from "@/lib/csrf";
import { getTenantDb } from "@/lib/tenant-context";
import { enforcePaidApi } from "@/lib/billing/enforce";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { userLocaleContext } from "@/lib/locale/resolve";
import { bookingDeps, bookingFailure, jsonBody, ownerContext } from "@/lib/booking/route-context";
import { manualBooking } from "@/lib/booking/owner";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";
const ROUTE = "/api/bookings";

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
  if (!body) return NextResponse.json({ error: "Send the booking as JSON." }, { status: 400 });
  const tenant = await getTenantDb();
  try {
    const d = await bookingDeps(ctx.tenantId, tenant, ctx.origin, ROUTE, "POST");
    const { timeZone } = await userLocaleContext(catalogDb, ctx.userId);
    const id = await manualBooking(d, body, timeZone);
    return NextResponse.json({ id }, { status: 201 });
  } catch (err) {
    return bookingFailure(err, ROUTE, "We couldn't save the booking just now. Please try again in a minute.");
  }
}

export const POST = withRequestLog(ROUTE, withRouteLimit("bookings.write", handlePOST, { account: sessionAccount }));
