// GET /api/payments/pay/[token] — a client follows the owner's payment link
// (app-business-core issue 401; billing-gap-fill-spec W3.2). The client does not sign in: the
// token alone finds the workspace and the request (lib/payments/links.ts). A due request
// goes straight to Stripe's hosted payment page on the OWNER's account, so card details
// never touch this app (SAQ-A); a paid one says so. Stripe sends the client back here
// with ?result=done or ?result=cancelled.
//
// The page is answered here as plain HTML with no script, so it needs no session, no
// cookie and no nonce; the edge middleware still sets its security headers.

import { NextResponse } from "next/server";
import { z } from "zod";
import { catalogDb } from "@/lib/catalog";
import { getDb } from "@/lib/db";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { getSetting } from "@/lib/settings/resolver";
import { billingConfig } from "@/config/billing";
import { getAppName } from "@/lib/branding";
import { openPayLink } from "@/lib/payments/service";
import { checkoutMethods } from "@/lib/payments/methods";
import { stripeCalls } from "@/lib/payments/stripe-calls";
import { recordError } from "@/lib/observability/error-log";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { parseQuery, queryField } from "@/lib/validation/input";

export const runtime = "nodejs";
const ROUTE = "/api/payments/pay/[token]";

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

async function page(status: number, title: string, body: string): Promise<Response> {
  const app = escapeHtml(await getAppName());
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex"><title>${escapeHtml(title)} — ${app}</title></head>` +
    `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5">` +
    `<main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p></main></body></html>`;
  return new NextResponse(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

const backQuery = z.object({ result: queryField });

async function handleGET(request: Request, context: { params: Promise<{ token: string }> }): Promise<Response> {
  const url = new URL(request.url);
  const denied = requireCapabilityForPath(url.pathname);
  if (denied) return denied;
  const { token } = await context.params;
  const asked = parseQuery(backQuery, url.searchParams);
  const result = asked.ok ? asked.data.result : undefined;
  if (result === "done") {
    return page(200, "Thank you", "Your payment has gone through. Stripe emails you a receipt; there is nothing more to do here.");
  }
  if (result === "cancelled") {
    // Back from Stripe's page without paying: say so, rather than send the client straight back.
    return page(200, "Payment not made", "Nothing has been taken. To pay, open the payment link again.");
  }
  try {
    const outcome = await openPayLink({
      catalog: catalogDb,
      stripe: stripeCalls,
      openTenant: getDb,
      paymentMethods: async (tenant) => checkoutMethods(await getSetting({ tenant, catalog: catalogDb }, "billing.payment_methods")),
      token,
      origin: url.origin,
      appId: billingConfig.appId,
    });
    if (outcome.kind === "checkout") return NextResponse.redirect(outcome.url, 303);
    if (outcome.kind === "paid") return page(200, "Already paid", "This payment has already been made. Thank you.");
    if (outcome.kind === "unavailable") {
      return page(409, "Payment not available", "This payment cannot be taken right now. Please contact the business that sent you the link.");
    }
    return page(404, "Link not found", "This payment link is not valid. Please check it, or ask the business to send it again.");
  } catch (err) {
    await recordError({
      message: `${ROUTE}: opening the payment page failed`,
      stack: err instanceof Error ? (err.stack ?? err.message) : String(err),
      route: ROUTE,
      method: "GET",
    });
    return page(502, "Please try again", "We couldn't open the payment page just now. Please try the link again in a minute.");
  }
}

export const GET = withRequestLog(ROUTE, withRouteLimit("payments.pay", handleGET));
