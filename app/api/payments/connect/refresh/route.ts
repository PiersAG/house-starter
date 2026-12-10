// GET /api/payments/connect/refresh — where Stripe sends the owner when a sign-up link has
// expired or was already used (app-business-core issue 401; W2.1): a fresh sign-up link for
// the same account, straight away. A GET because Stripe redirects the owner's browser
// here; it acts only for the signed-in owner's own workspace.

import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { ownerContext } from "@/lib/payments/route-context";
import { startConnect } from "@/lib/payments/service";
import { stripeCalls } from "@/lib/payments/stripe-calls";
import { recordError } from "@/lib/observability/error-log";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";
const ROUTE = "/api/payments/connect/refresh";

async function handleGET(request: Request): Promise<Response> {
  // Off capability: absent, before anything else runs (capability-model-spec R2).
  const off = requireCapabilityForPath(new URL(request.url).pathname);
  if (off) return off;
  const session = await auth();
  const ctx = await ownerContext(request, session);
  if (ctx instanceof Response) return ctx;
  try {
    return NextResponse.redirect(await startConnect({ catalog: catalogDb, stripe: stripeCalls, ...ctx }), 303);
  } catch (err) {
    await recordError({
      message: `${ROUTE}: a fresh Stripe sign-up link could not be made`,
      stack: err instanceof Error ? (err.stack ?? err.message) : String(err),
      route: ROUTE,
      method: "GET",
    });
    return NextResponse.redirect(new URL("/dashboard/payments?connect=unknown", ctx.origin), 303);
  }
}

export const GET = withRequestLog(ROUTE, withRouteLimit("payments.write", handleGET, { account: sessionAccount }));
