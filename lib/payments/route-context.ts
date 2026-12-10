// What every owner-side client-payments route checks before it does anything
// (app-business-core #401): the capability is on (a 404 otherwise — defence in depth
// behind the edge middleware, capability-model-spec R2), the caller is signed in, and the
// workspace comes from the session, never from the request. Each route reads the session
// itself (`await auth()`, issue 516) and, for a write, checks this session's request
// token itself (`verifyCsrf`, lib/csrf.ts, issue 353), as the source scans require.

import "server-only";

import { NextResponse } from "next/server";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { requireTenantId } from "@/lib/tenant-context";
import { billingConfig } from "@/config/billing";
import { PaymentsRefusal } from "@/lib/payments/service";
import { serviceFailure } from "@/lib/observability/service-failure";

export interface OwnerContext {
  userId: string;
  email: string | null;
  tenantId: string;
  origin: string;
  appId: string;
}

type Session = { user?: { id?: string; email?: string | null; sessionId?: string } } | null;

/** The owner's context, or the Response that ends the request. */
export async function ownerContext(
  request: Request,
  session: Session,
): Promise<OwnerContext | Response> {
  const url = new URL(request.url);
  const denied = requireCapabilityForPath(url.pathname);
  if (denied) return denied;
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
  return {
    userId,
    email: session?.user?.email ?? null,
    tenantId: await requireTenantId(),
    origin: url.origin,
    appId: billingConfig.appId,
  };
}

/** A plain refusal, or Stripe's failure logged under a support reference (never its text). */
export async function paymentsFailure(err: unknown, route: string, message: string): Promise<Response> {
  if (err instanceof PaymentsRefusal) return NextResponse.json({ error: err.message }, { status: err.status });
  return serviceFailure(err, { route, message });
}
