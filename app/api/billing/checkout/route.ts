// POST /api/billing/checkout — start a subscription.
//
// Creates a Stripe Checkout session for the signed-in user from the app's
// configured price (config/billing.ts) and returns the hosted-checkout URL for
// the client to redirect to. Requires an authenticated session.
//
// The refund policy (/refund-policy) is linked on the Stripe payment page, above
// the pay button, so the customer sees it before paying (issue 354, Matt Murphy
// item 138). A Stripe failure answers a plain message with a support reference and
// is written to the app's error log, never shown raw (issue 373).
//
// A write endpoint, so it needs this session's request token from the app's own
// origin (lib/csrf.ts, app-business-core issue 353): another website cannot start
// a payment in a customer's name.
//
// Pricing options (app-business-core issue 379, config/pricing.ts): the body may name
// `{ "tier": "<tier>", "interval": "month" | "year" }`. With every option off and no
// body, the session uses priceIds.default exactly as before. Asking for a tier or the
// yearly price while that option is off answers 404; with regional prices on, the
// visitor's country (Vercel's x-vercel-ip-country header) picks its region's price;
// with promotion codes on, Stripe's payment page shows its code box. The choice is
// lib/pricing/options.ts choosePrice, never a price id sent by the browser. With metered
// usage on, the subscription also gets the usage price (lib/pricing/options.ts
// checkoutLineItems).
//
// The chosen price is written onto the session's metadata (`price_id`), and the account onto
// the subscription's (`user_id`), so the webhook knows the plan the moment the checkout
// completes (app-business-core issue 1416): a customer who buys a higher tier has it at once.
//
// Request key (app-business-core issue 786, lib/pricing/request-key.ts): a double click or a
// retried request opens the same payment page, never a second one.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getStripe } from "@/lib/billing/stripe";
import { billingConfig } from "@/config/billing";
import { checkoutTaxParams } from "@/lib/billing/tax";
import { requireSubscriptionBillingForPath } from "@/lib/billing/guard";
import { verifyCsrf } from "@/lib/csrf";
import { serviceFailure } from "@/lib/observability/service-failure";
import { catalogDb } from "@/lib/catalog";
import { accessMessage, checkSensitiveAccess } from "@/lib/session/guard";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { checkoutLineItems, checkoutPricingParams, choosePrice, readPlanBody, type PlanChoice } from "@/lib/pricing/options";
import { checkoutRequestKey } from "@/lib/pricing/request-key";

import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";
export const runtime = "nodejs";

async function handlePOST(request: Request): Promise<Response> {
  // Defence in depth behind the edge middleware: an app whose commission
  // declared no subscription answers 404 here BEFORE the session lookup and
  // before any Stripe call, so no code path can reach checkout with the
  // template's stub price.
  const denied = requireSubscriptionBillingForPath(new URL(request.url).pathname);
  if (denied) return denied;

  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json(
      { error: "You must be signed in to subscribe." },
      { status: 401 },
    );
  }

  // Issue 353 (SEC.12 leg b): this session's request token, from the app's own
  // origin, before any database read or Stripe call.
  const forged = verifyCsrf(request, session);
  if (forged) return forged;

  // Context-aware access (app-business-core issue 741): starting a payment.
  const access = await checkSensitiveAccess(catalogDb, session, "billing.checkout", "/dashboard");
  const refused = accessMessage(access);
  if (refused) {
    return NextResponse.json(
      { error: refused, loginPath: access.loginPath },
      { status: access.decision === "deny" ? 403 : 401 },
    );
  }

  // Only `tier` and `interval` are read; any other field is refused (issue 448).
  const body = readPlanBody(await request.text(), ["tier", "interval"] as const);
  if (!body.ok) return NextResponse.json({ error: body.error }, { status: body.status });
  const choice: PlanChoice = body.value;
  const chosen = choosePrice(choice, request.headers.get("x-vercel-ip-country"));
  if (!chosen.ok) return NextResponse.json({ error: chosen.error }, { status: chosen.status });
  const priceId = chosen.priceId;
  const lines = checkoutLineItems(priceId, chosen.interval);
  if (!lines.ok) return NextResponse.json({ error: lines.error }, { status: lines.status });
  const requestKey = checkoutRequestKey(request, userId, `subscription:${chosen.key}`);
  if (!requestKey.ok) return NextResponse.json({ error: requestKey.error }, { status: requestKey.status });
  const origin = new URL(request.url).origin;

  // stripe-per-app-accounts: tag the session and the subscription with this
  // app's id so every Stripe object created by the app's own code is traceable
  // to its app. The customer and price carry the same app_id, set at their
  // creation in the app's own Stripe account (docs/per-app-stripe-account.md).
  const appMetadata = { app_id: billingConfig.appId };

  let checkout;
  try {
    checkout = await getStripe().checkout.sessions.create(
      {
        mode: "subscription",
        // only the methods with a tested path (issue 780; config/billing.ts paymentMethods)
        payment_method_types: billingConfig.paymentMethods,
        // VAT / sales tax, off until the VAT threshold (issue 523; lib/billing/tax.ts)
        ...checkoutTaxParams(billingConfig.automaticTax),
        // promotion codes, off unless the app switches them on (issue 379; config/pricing.ts)
        ...checkoutPricingParams(),
        line_items: lines.items,
        client_reference_id: userId,
        customer_email: session.user?.email ?? undefined,
        metadata: { ...appMetadata, price_id: priceId },
        success_url: `${origin}/dashboard?checkout=success`,
        cancel_url: `${origin}/dashboard?checkout=cancelled`,
        custom_text: {
          submit: { message: `Before you pay, read our refund policy: ${origin}/refund-policy` },
        },
        subscription_data: {
          metadata: { ...appMetadata, user_id: userId },
          ...(billingConfig.trialDays > 0
            ? { trial_period_days: billingConfig.trialDays }
            : {}),
        },
      },
      { idempotencyKey: requestKey.key },
    );
  } catch (err) {
    return serviceFailure(err, {
      route: "/api/billing/checkout",
      message: "We couldn't start checkout. Please try again in a minute.",
    });
  }

  return NextResponse.json({ url: checkout.url });
}

// One structured log line per request, with its id (issue 503).
export const POST = withRequestLog("/api/billing/checkout", withRouteLimit("billing.session", handlePOST, { account: sessionAccount }));
