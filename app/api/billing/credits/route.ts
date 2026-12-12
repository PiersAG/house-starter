// POST /api/billing/credits — buy a pack of credits (app-business-core issue 379, credit
// top-ups; Matt Murphy item 258 (2)).
//
// Body: `{ "pack": "<pack>" }`, a key of config/pricing.ts creditPacks. Creates a one-off
// Stripe Checkout session (mode "payment") for that pack's price (config/billing.ts
// priceIds["credits.<pack>"]) and returns the payment page's URL. The credits are added by
// the webhook once Stripe says the pack is paid (lib/billing/webhook.ts), never here: a
// customer who closes the page has bought nothing.
//
// OFF is enforced here, not only by hiding the button: with credit top-ups off (or credits
// off) every request answers 404, after the same-origin check (lib/csrf.ts) and before any
// database read or Stripe call. A pack that does not exist, or has no price, answers 404 too.
// The browser never sends a price id or a number of credits: both come from the config.
//
// Request key (app-business-core issue 786, lib/pricing/request-key.ts): a double click or
// a retried request opens the same payment page.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getStripe } from "@/lib/billing/stripe";
import { billingConfig } from "@/config/billing";
import { requireSubscriptionBillingForPath } from "@/lib/billing/guard";
import { getSubscriptionByUserId } from "@/lib/billing/subscriptions";
import { verifyCsrf } from "@/lib/csrf";
import { serviceFailure } from "@/lib/observability/service-failure";
import { catalogDb } from "@/lib/catalog";
import { accessMessage, checkSensitiveAccess } from "@/lib/session/guard";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { chooseCreditPack, creditTopUpsOn, readPlanBody } from "@/lib/pricing/options";
import { checkoutRequestKey } from "@/lib/pricing/request-key";
import { CREDIT_TOP_UP } from "@/lib/pricing/top-up";

import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";
export const runtime = "nodejs";

async function handlePOST(request: Request): Promise<Response> {
  // Defence in depth behind the edge middleware: an app that sells no subscription
  // answers 404 before the session lookup and any Stripe call.
  const denied = requireSubscriptionBillingForPath(new URL(request.url).pathname);
  if (denied) return denied;

  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "You must be signed in to buy credits." }, { status: 401 });
  }

  // This session's request token, from the app's own origin (issue 353), before the
  // switch's 404 and before any database read or Stripe call.
  const forged = verifyCsrf(request, session);
  if (forged) return forged;
  if (!creditTopUpsOn()) return NextResponse.json({ error: "Not found." }, { status: 404 });

  // Context-aware access (app-business-core issue 741): starting a payment.
  const access = await checkSensitiveAccess(catalogDb, session, "billing.checkout", "/dashboard");
  const refused = accessMessage(access);
  if (refused) {
    return NextResponse.json(
      { error: refused, loginPath: access.loginPath },
      { status: access.decision === "deny" ? 403 : 401 },
    );
  }

  // Only `pack` is read; any other field is refused (issue 448).
  const body = readPlanBody(await request.text(), ["pack"] as const);
  if (!body.ok) return NextResponse.json({ error: body.error }, { status: body.status });
  const chosen = chooseCreditPack(body.value.pack);
  if (!chosen.ok) return NextResponse.json({ error: chosen.error }, { status: chosen.status });
  const requestKey = checkoutRequestKey(request, userId, `credits:${chosen.pack}`);
  if (!requestKey.ok) return NextResponse.json({ error: requestKey.error }, { status: requestKey.status });

  // The account's Stripe customer when it has one, so the purchase sits beside its
  // subscription; otherwise Stripe makes one from the email.
  const sub = await getSubscriptionByUserId(catalogDb, userId);
  const origin = new URL(request.url).origin;
  const metadata = {
    app_id: billingConfig.appId,
    kind: CREDIT_TOP_UP,
    user_id: userId,
    pack: chosen.pack,
    credits: String(chosen.credits),
  };

  let checkout;
  try {
    checkout = await getStripe().checkout.sessions.create(
      {
        mode: "payment",
        payment_method_types: billingConfig.paymentMethods,
        line_items: [{ price: chosen.priceId, quantity: 1 }],
        client_reference_id: userId,
        ...(sub?.stripeCustomerId
          ? { customer: sub.stripeCustomerId }
          : { customer_email: session.user?.email ?? undefined, customer_creation: "always" as const }),
        metadata,
        payment_intent_data: { metadata },
        success_url: `${origin}/dashboard?credits=bought`,
        cancel_url: `${origin}/dashboard?credits=cancelled`,
        custom_text: {
          submit: { message: `Before you pay, read our refund policy: ${origin}/refund-policy` },
        },
      },
      { idempotencyKey: requestKey.key },
    );
  } catch (err) {
    return serviceFailure(err, {
      route: "/api/billing/credits",
      message: "We couldn't start the payment. Please try again in a minute.",
    });
  }

  return NextResponse.json({ url: checkout.url });
}

// One structured log line per request, with its id (issue 503).
export const POST = withRequestLog(
  "/api/billing/credits",
  withRouteLimit("billing.session", handlePOST, { account: sessionAccount }),
);
