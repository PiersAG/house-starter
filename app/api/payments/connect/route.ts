// POST /api/payments/connect — start (or resume) connecting the owner's payout account
// (app-business-core issue 401; billing-gap-fill-spec W2.1). Makes a Connect Standard account
// for the workspace the first time, then answers Stripe's hosted sign-up page, where
// Stripe collects the owner's identity, bank and tax details (by law, Stripe's job).
//
// A write endpoint (lib/csrf.ts): another website cannot start it in an owner's name.
// Where the money goes is a high-sensitivity action (config/data-sensitivity.ts).

import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog";
import { verifyCsrf } from "@/lib/csrf";
import { auth } from "@/lib/auth";
import { accessMessage, checkSensitiveAccess } from "@/lib/session/guard";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { ownerContext, paymentsFailure } from "@/lib/payments/route-context";
import { startConnect } from "@/lib/payments/service";
import { stripeCalls } from "@/lib/payments/stripe-calls";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";
const ROUTE = "/api/payments/connect";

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
  const access = await checkSensitiveAccess(catalogDb, session, "payments.connect", "/dashboard/payments");
  const refused = accessMessage(access);
  if (refused) {
    return NextResponse.json(
      { error: refused, loginPath: access.loginPath },
      { status: access.decision === "deny" ? 403 : 401 },
    );
  }
  try {
    const url = await startConnect({ catalog: catalogDb, stripe: stripeCalls, ...ctx });
    return NextResponse.json({ url });
  } catch (err) {
    return paymentsFailure(err, ROUTE, "We couldn't reach Stripe to connect your account. Please try again in a minute.");
  }
}

export const POST = withRequestLog(ROUTE, withRouteLimit("payments.write", handlePOST, { account: sessionAccount }));
