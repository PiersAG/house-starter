// GET/POST /api/bookings/p/[token] — the open booking page (app-business-core issue 371; booking
// spec policy 1). It takes bookings only while the owner has opened booking to everyone
// (booking.access = public; gated by default) — otherwise it says the business is not taking
// bookings here. Whoever books gives a name and an email and is sent on to their own private
// booking link (/api/bookings/c/…). The token alone finds the workspace; closed while booking
// is off (404); a post is accepted from this app's own origin only and rate-limited per address.

import { NextResponse } from "next/server";
import { z } from "zod";
import { catalogDb } from "@/lib/catalog";
import { getDb } from "@/lib/db";
import { verifySameOrigin } from "@/lib/csrf";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { getAppName } from "@/lib/branding";
import { senderName } from "@/lib/comms/notify";
import { notice, pageResponse } from "@/lib/comms/client-page";
import { resolveBookingLink } from "@/lib/booking/links";
import { readPolicy } from "@/lib/booking/policy";
import { bookingDeps } from "@/lib/booking/route-context";
import { BookingRefusal } from "@/lib/booking/types";
import { publicStart } from "@/lib/booking/client";
import { publicBody } from "@/lib/booking/client-page";
import { recordError } from "@/lib/observability/error-log";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { rawField } from "@/lib/validation/input";

export const runtime = "nodejs";
const ROUTE = "/api/bookings/p/[token]";

const startForm = z.object({ name: rawField, email: rawField });

type Ctx = { params: Promise<{ token: string }> };

async function render(token: string, opts: { status?: number; error?: string | null } = {}): Promise<Response> {
  const appName = await getAppName();
  const link = await resolveBookingLink(catalogDb, token, "public");
  if (!link) return pageResponse(404, "Link not found", appName, notice("This booking link is not valid."));
  const tenant = await getDb(link.tenantId);
  if ((await readPolicy({ tenant, catalog: catalogDb })).access !== "public") {
    return pageResponse(409, "Not taking bookings here", appName, notice("This business is not taking bookings here. Please contact them."));
  }
  const fromName = await senderName(tenant, appName);
  return pageResponse(opts.status ?? 200, `Book with ${fromName}`, appName, publicBody({ fromName, action: `/api/bookings/p/${token}`, error: opts.error ?? null }));
}

async function failure(err: unknown, method: string): Promise<Response> {
  await recordError({
    message: `${ROUTE}: the open booking page failed`,
    stack: err instanceof Error ? (err.stack ?? err.message) : String(err),
    route: ROUTE,
    method,
  });
  return pageResponse(502, "Please try again", await getAppName(), notice("Something went wrong just now. Please try again in a minute."));
}

async function handleGET(request: Request, context: Ctx): Promise<Response> {
  const denied = requireCapabilityForPath(new URL(request.url).pathname);
  if (denied) return denied;
  const { token } = await context.params;
  try {
    return await render(token);
  } catch (err) {
    return failure(err, "GET");
  }
}

async function handlePOST(request: Request, context: Ctx): Promise<Response> {
  const url = new URL(request.url);
  const denied = requireCapabilityForPath(url.pathname);
  if (denied) return denied;
  // A form from another website is refused.
  const forged = verifySameOrigin(request);
  if (forged) return forged;
  const { token } = await context.params;
  let form: z.infer<typeof startForm>;
  try {
    form = startForm.parse(Object.fromEntries(await request.formData()));
  } catch {
    return NextResponse.json({ error: "Send the form." }, { status: 400 });
  }
  try {
    const link = await resolveBookingLink(catalogDb, token, "public");
    if (!link) return render(token);
    const d = await bookingDeps(link.tenantId, await getDb(link.tenantId), url.origin, ROUTE, "POST");
    const path = await publicStart(d, { name: form.name ?? null, email: form.email ?? null });
    return NextResponse.redirect(new URL(path, url.origin), 303);
  } catch (err) {
    if (err instanceof BookingRefusal) return render(token, { status: err.status, error: err.message });
    return failure(err, "POST");
  }
}

export const GET = withRequestLog(ROUTE, withRouteLimit("bookings.client", handleGET));
export const POST = withRequestLog(ROUTE, withRouteLimit("bookings.client", handlePOST));
