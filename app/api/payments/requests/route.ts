// POST /api/payments/requests — the owner raises a payment request against a client
// (app-business-core issue 401; billing-gap-fill-spec W3.1): stored in the owner's own
// database as a due item, with its own Stripe price on the owner's account. Refused until
// the payout account is active (W2.2). The currency comes from billing.currency.

import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { verifyCsrf } from "@/lib/csrf";
import { getTenantDb } from "@/lib/tenant-context";
import { enforcePaidApi } from "@/lib/billing/enforce";
import { getSetting } from "@/lib/settings/resolver";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { ownerContext, paymentsFailure } from "@/lib/payments/route-context";
import { raiseRequest, type RequestInput } from "@/lib/payments/service";
import { stripeCalls } from "@/lib/payments/stripe-calls";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";

export const runtime = "nodejs";
const ROUTE = "/api/payments/requests";

// The fields a payment request may carry, and no other. What each may hold, and the message
// for one that is wrong, is checkRequestInput's (lib/payments/service.ts).
const field = z.unknown();
const requestBody = z.object({
  clientName: field,
  clientEmail: field,
  description: field,
  amount: field,
  interval: field,
  linkedRef: field,
});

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
  const unpaid = await enforcePaidApi(catalogDb, ctx.userId, ROUTE);
  if (unpaid) return unpaid;
  let input: RequestInput;
  try {
    input = requestBody.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "Send the request's details as JSON." }, { status: 400 });
  }
  const tenant = await getTenantDb();
  try {
    const id = await raiseRequest({
      catalog: catalogDb,
      tenant,
      stripe: stripeCalls,
      ...ctx,
      currency: await getSetting({ tenant, catalog: catalogDb }, "billing.currency"),
      input,
    });
    return NextResponse.json({ id }, { status: 201 });
  } catch (err) {
    return paymentsFailure(err, ROUTE, "We couldn't set the payment up with Stripe. Please try again in a minute.");
  }
}

export const POST = withRequestLog(ROUTE, withRouteLimit("payments.write", handlePOST, { account: sessionAccount }));
