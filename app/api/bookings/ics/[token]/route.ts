// GET /api/bookings/ics/[token] — the owner's private calendar feed (app-business-core issue 371;
// booking spec A4): their confirmed bookings from the last 30 days onward, as an iCalendar file
// that Google, Outlook or Apple Calendar subscribe to. Read-only. The token alone finds the
// workspace (only its hash is stored; making a new feed link stops the old one); closed while
// booking is off (404); rate-limited per address.

import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog";
import { getDb } from "@/lib/db";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { getAppName } from "@/lib/branding";
import { resolveBookingLink } from "@/lib/booking/links";
import { listBookings, listServices } from "@/lib/booking/store";
import { calendarFeed } from "@/lib/booking/ics";
import { recordError } from "@/lib/observability/error-log";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";

export const runtime = "nodejs";
const ROUTE = "/api/bookings/ics/[token]";
const PAST_DAYS = 30;

type Ctx = { params: Promise<{ token: string }> };

async function handleGET(request: Request, context: Ctx): Promise<Response> {
  const url = new URL(request.url);
  const denied = requireCapabilityForPath(url.pathname);
  if (denied) return denied;
  const { token } = await context.params;
  try {
    const link = await resolveBookingLink(catalogDb, token, "calendar");
    if (!link) return NextResponse.json({ error: "This calendar link is not valid." }, { status: 404 });
    const tenant = await getDb(link.tenantId);
    const names = new Map((await listServices(tenant)).map((s) => [s.id, s.name]));
    const since = Date.now() - PAST_DAYS * 86_400_000;
    const items = (await listBookings(tenant, { since }))
      .filter((b) => b.status === "confirmed")
      .map((b) => ({
        id: b.id,
        starts: b.starts,
        ends: b.ends,
        service: names.get(b.serviceId) ?? "Booking",
        clientName: b.clientName,
        locationDetail: b.locationDetail,
        updatedAt: b.updatedAt,
      }));
    const body = calendarFeed(`${await getAppName()} bookings`, url.host, items);
    return new NextResponse(body, {
      headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
  } catch (err) {
    await recordError({
      message: `${ROUTE}: the calendar feed failed`,
      stack: err instanceof Error ? (err.stack ?? err.message) : String(err),
      route: ROUTE,
      method: "GET",
    });
    return NextResponse.json({ error: "The calendar could not be read just now." }, { status: 502 });
  }
}

export const GET = withRequestLog(ROUTE, withRouteLimit("bookings.calendar", handleGET));
