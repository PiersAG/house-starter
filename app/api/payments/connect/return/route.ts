// GET /api/payments/connect/return — where Stripe's hosted sign-up sends the owner back
// (app-business-core issue 401; W2.1). Reads the account's flags from Stripe, stores them,
// and returns the owner to the payments page, which shows the new state. Stripe's
// account.updated notice (app/api/payments/webhook) keeps the flags current after that.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { ownerContext } from "@/lib/payments/route-context";
import { refreshAccount } from "@/lib/payments/service";
import { stripeCalls } from "@/lib/payments/stripe-calls";
import { recordError } from "@/lib/observability/error-log";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";
const ROUTE = "/api/payments/connect/return";

async function handleGET(request: Request): Promise<Response> {
  // Off capability: absent, before anything else runs (capability-model-spec R2).
  const off = requireCapabilityForPath(new URL(request.url).pathname);
  if (off) return off;
  const session = await auth();
  const ctx = await ownerContext(request, session);
  if (ctx instanceof Response) return ctx;
  const back = new URL("/dashboard/payments", ctx.origin);
  try {
    back.searchParams.set("connect", await refreshAccount({ catalog: catalogDb, stripe: stripeCalls, tenantId: ctx.tenantId }));
  } catch (err) {
    // The page still loads with the last state it knew; the failure is in the error log.
    await recordError({
      message: `${ROUTE}: reading the payout account from Stripe failed`,
      stack: err instanceof Error ? (err.stack ?? err.message) : String(err),
      route: ROUTE,
      method: "GET",
    });
    back.searchParams.set("connect", "unknown");
  }
  return NextResponse.redirect(back, 303);
}

export const GET = withRequestLog(ROUTE, withRouteLimit("payments.write", handleGET, { account: sessionAccount }));
