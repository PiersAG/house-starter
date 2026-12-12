// POST /api/payments/webhook — Stripe's notices about the owners' connected accounts
// (app-business-core issue 401; billing-gap-fill-spec W2.1, W3.2). A Connect endpoint of its
// own, separate from the subscription webhook (app/api/billing/webhook), with its own
// signing secret STRIPE_CONNECT_WEBHOOK_SECRET, checked against the RAW body before
// anything else. The handler (lib/payments/webhook.ts) applies each notice once.
//
// A handler failure answers 500 with a fixed message and goes to the error log; the
// handler has released its claim, so Stripe's retry runs it again.

import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog";
import { getDb } from "@/lib/db";
import { getStripe } from "@/lib/billing/stripe";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { readSecret } from "@/lib/secrets";
import { handleConnectEvent, type ConnectEvent } from "@/lib/payments/webhook";
import { stripeCalls } from "@/lib/payments/stripe-calls";
import { recordError } from "@/lib/observability/error-log";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { isCapabilityEnabled } from "@/lib/capabilities/flags";
import { bookingPaid } from "@/lib/booking/payment";
import { bookingDeps } from "@/lib/booking/route-context";

export const runtime = "nodejs";
const ROUTE = "/api/payments/webhook";

async function handlePOST(request: Request): Promise<Response> {
  const denied = requireCapabilityForPath(new URL(request.url).pathname);
  if (denied) return denied;

  const secret = readSecret("STRIPE_CONNECT_WEBHOOK_SECRET");
  if (!secret) {
    return NextResponse.json({ error: "The payments webhook is not configured." }, { status: 500 });
  }
  const signature = request.headers.get("stripe-signature");
  if (!signature) return NextResponse.json({ error: "Missing stripe-signature header." }, { status: 400 });

  const body = await request.text();
  let event: ConnectEvent;
  try {
    event = getStripe().webhooks.constructEvent(body, signature, secret) as unknown as ConnectEvent;
  } catch {
    return NextResponse.json({ error: "Invalid signature." }, { status: 400 });
  }

  try {
    await handleConnectEvent(
      {
        catalog: catalogDb,
        openTenant: getDb,
        stripe: stripeCalls,
        report: async (message, context) => {
          await recordError({ message: `payments: ${message}`, route: ROUTE, method: "POST", context });
        },
        // A booking's payment confirms the booking (app-business-core issue 371, booking spec B4, R3).
        onPaid: async (tenantId, tenant, paid) => {
          if (!isCapabilityEnabled("booking")) return;
          await bookingPaid(await bookingDeps(tenantId, tenant, new URL(request.url).origin, ROUTE, "POST"), paid);
        },
      },
      event,
    );
  } catch (err) {
    await recordError({
      message: `payments webhook failed on ${event.type}`,
      stack: err instanceof Error ? (err.stack ?? err.message) : String(err),
      route: ROUTE,
      method: "POST",
      context: { event: event.id, type: event.type },
    });
    return NextResponse.json({ error: "Webhook handling failed; Stripe will retry." }, { status: 500 });
  }
  return NextResponse.json({ received: true });
}

export const POST = withRequestLog(ROUTE, withRouteLimit("payments.webhook", handlePOST));
