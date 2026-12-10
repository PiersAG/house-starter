// What every owner-side messaging route checks before it does anything
// (app-business-core #402): the capability is on (a 404 otherwise — defence in depth
// behind the edge middleware, capability-model-spec R2), the caller is signed in, and the
// workspace comes from the session, never from the request. Each route reads the session
// itself (`await auth()`, issue 516) and, for a write, checks this session's request token
// itself (`verifyCsrf`, lib/csrf.ts, issue 353), as the source scans require.

import "server-only";

import { NextResponse } from "next/server";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { requireTenantId } from "@/lib/tenant-context";
import { CommsRefusal } from "@/lib/comms/input";
import { recordError } from "@/lib/observability/error-log";
import { serviceFailure } from "@/lib/observability/service-failure";

export interface OwnerContext {
  userId: string;
  tenantId: string;
  origin: string;
}

type Session = { user?: { id?: string; email?: string | null; sessionId?: string } } | null;

/** The owner's context, or the Response that ends the request. */
export async function ownerContext(request: Request, session: Session): Promise<OwnerContext | Response> {
  const url = new URL(request.url);
  const denied = requireCapabilityForPath(url.pathname);
  if (denied) return denied;
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
  return { userId, tenantId: await requireTenantId(), origin: url.origin };
}

/** The request's JSON body as an object, or null when it is not one. */
export async function jsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await request.json();
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A plain refusal, or an unexpected fault logged under a support reference (never its text). */
export async function commsFailure(err: unknown, route: string, message: string): Promise<Response> {
  if (err instanceof CommsRefusal) return NextResponse.json({ error: err.message }, { status: err.status });
  return serviceFailure(err, { route, message });
}

/** Records a failed notice email in the app's error log (fail loudly, never swallow). */
export function reporter(route: string, method: string) {
  return async (message: string, err: unknown): Promise<void> => {
    await recordError({
      message: `${route}: ${message}`,
      stack: err instanceof Error ? (err.stack ?? err.message) : String(err),
      route,
      method,
    });
  };
}

/** The 36-character ids the template issues (crypto.randomUUID). */
export const THREAD_ID = /^[0-9a-f-]{36}$/;
