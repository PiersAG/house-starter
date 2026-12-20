// GET/POST /api/bookings/c/[token] — a client's private booking link (app-business-core issue
// 371; booking spec B1–B6, C1, C3, D2, D3). The client does not sign in: the token alone finds
// the workspace and the client (lib/booking/links.ts); the client never names either, and sees
// only their own bookings. Closed while booking is off (404). A form post is accepted from this
// app's own origin only (verifySameOrigin, lib/csrf.ts) and is rate-limited per address; each
// client may have only a few bookings waiting at once (lib/booking/policy.ts).

import { NextResponse } from "next/server";
import { z } from "zod";
import { catalogDb } from "@/lib/catalog";
import { getDb } from "@/lib/db";
import { verifySameOrigin } from "@/lib/csrf";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { getAppName } from "@/lib/branding";
import { senderName } from "@/lib/comms/notify";
import { notice, pageResponse } from "@/lib/comms/client-page";
import { headerLocale, mergeLocale } from "@/lib/locale/resolve";
import { bookingDeps } from "@/lib/booking/route-context";
import { BookingRefusal } from "@/lib/booking/types";
import { clientBook, clientCancel, clientPay, clientReschedule, clientView, openClientLink } from "@/lib/booking/client";
import { clientBody } from "@/lib/booking/client-page";
import { recordError } from "@/lib/observability/error-log";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { parseQuery, queryField, rawField } from "@/lib/validation/input";

export const runtime = "nodejs";
const ROUTE = "/api/bookings/c/[token]";
const ID = /^[0-9a-f-]{36}$/;

const linkQuery = z.object({ service: queryField, from: queryField, move: queryField, paid: queryField });
const linkForm = z.object({ action: rawField, service: rawField, starts: rawField, address: rawField, booking: rawField });

type Ctx = { params: Promise<{ token: string }> };

const NOT_FOUND = "This booking link is not valid. Please check it, or ask the business to send it again.";

async function render(
  request: Request,
  token: string,
  opts: { status?: number; error?: string | null; message?: string | null } = {},
): Promise<Response> {
  const url = new URL(request.url);
  const appName = await getAppName();
  const opened = await openClientLink(catalogDb, getDb, token);
  if (!opened) return pageResponse(404, "Link not found", appName, notice(NOT_FOUND));
  const d = await bookingDeps(opened.tenantId, opened.tenant, url.origin, ROUTE, request.method);
  // An address that does not read as ours shows the plain page, as an unknown value always has.
  const asked = parseQuery(linkQuery, url.searchParams);
  const query = asked.ok ? asked.data : {};
  const service = query.service;
  const fromRaw = Number(query.from ?? "0");
  const from = Number.isSafeInteger(fromRaw) && fromRaw > 0 ? fromRaw : Date.now();
  const move = query.move;
  const view = await clientView(d, opened.client, service && ID.test(service) ? service : null, from);
  const paid = query.paid === "1" ? "Thank you. Your booking is confirmed as soon as the payment comes through." : null;
  return pageResponse(
    opts.status ?? 200,
    "Book a session",
    appName,
    clientBody({
      view,
      clientName: opened.client.name,
      fromName: await senderName(opened.tenant, appName),
      action: `/api/bookings/c/${token}`,
      // The client has no account: their connection's time zone and their browser's region (issue 522).
      reader: mergeLocale(headerLocale(request.headers)),
      from: Math.max(from, Date.now()),
      moving: move && ID.test(move) && view.bookings.some((b) => b.id === move && b.canReschedule) ? move : null,
      error: opts.error ?? null,
      message: opts.message ?? paid,
    }),
  );
}

async function failure(err: unknown, method: string): Promise<Response> {
  await recordError({
    message: `${ROUTE}: the client's booking page failed`,
    stack: err instanceof Error ? (err.stack ?? err.message) : String(err),
    route: ROUTE,
    method,
  });
  return pageResponse(502, "Please try again", await getAppName(), notice("Something went wrong just now. Please try the link again in a minute."));
}

async function handleGET(request: Request, context: Ctx): Promise<Response> {
  const denied = requireCapabilityForPath(new URL(request.url).pathname);
  if (denied) return denied;
  const { token } = await context.params;
  try {
    return await render(request, token);
  } catch (err) {
    return failure(err, "GET");
  }
}

async function handlePOST(request: Request, context: Ctx): Promise<Response> {
  const url = new URL(request.url);
  const denied = requireCapabilityForPath(url.pathname);
  if (denied) return denied;
  // A form from another website is refused: the client's browser posts only from this page.
  const forged = verifySameOrigin(request);
  if (forged) return forged;
  const { token } = await context.params;
  let form: z.infer<typeof linkForm>;
  try {
    form = linkForm.parse(Object.fromEntries(await request.formData()));
  } catch {
    return NextResponse.json({ error: "Send the form." }, { status: 400 });
  }
  const self = `/api/bookings/c/${token}`;
  try {
    const opened = await openClientLink(catalogDb, getDb, token);
    if (!opened) return render(request, token);
    const d = await bookingDeps(opened.tenantId, opened.tenant, url.origin, ROUTE, "POST");
    const action = form.action;
    const back = (message: string) => render(request, token, { message });
    if (action === "book") {
      const out = await clientBook(d, opened.client, {
        serviceId: form.service ?? null,
        starts: form.starts ?? null,
        address: form.address ?? null,
        timeZone: headerLocale(request.headers).timeZone ?? null,
        returnPath: self,
      });
      return out.kind === "pay" ? NextResponse.redirect(out.url, 303) : back(out.message);
    }
    if (action === "pay") {
      const out = await clientPay(d, opened.client, form.booking ?? null, self);
      return out.kind === "checkout" ? NextResponse.redirect(out.url, 303) : back("This booking is already paid.");
    }
    if (action === "cancel") return back(await clientCancel(d, opened.client, form.booking ?? null));
    if (action === "move") {
      await clientReschedule(d, opened.client, form.booking ?? null, form.starts ?? null);
      return back("Moved. A confirmation is on its way.");
    }
    return render(request, token, { status: 400, error: "Choose what to do." });
  } catch (err) {
    if (err instanceof BookingRefusal) return render(request, token, { status: err.status, error: err.message });
    return failure(err, "POST");
  }
}

export const GET = withRequestLog(ROUTE, withRouteLimit("bookings.client", handleGET));
export const POST = withRequestLog(ROUTE, withRouteLimit("bookings.client", handlePOST));
