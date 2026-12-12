// POST /api/auth/forgot-password — request a password-reset email.
//
// Always responds with the SAME answer — status, body and timing — whether or
// not the email is registered, so the endpoint cannot be used to enumerate
// accounts. The actual work (look up, issue token, send email) runs only after
// the answer has gone (requestPasswordResetAfterAnswer, app-business-core issue
// 1417): a failure inside it, such as a missing secret-box key or a database
// error, cannot turn a known address's answer into a 500, and the time the work
// takes cannot be measured from the answer. A failure is recorded in the app's
// error log and Sentry (rule 20), never with the address. Rate-limited like the
// other auth endpoints.
//
// Driven through its real handler in tests/unit/forgot-password-route.test.ts;
// requestPasswordReset and requestPasswordResetAfterAnswer are unit-tested
// directly.

import { NextResponse } from "next/server";
import { z } from "zod";
import { catalogDb } from "@/lib/catalog";
import { requestPasswordResetAfterAnswer } from "@/lib/password-reset";
import { AUTH_RATE_LIMITS, checkAuthRateLimit } from "@/lib/auth-rate-limit";
import { canonicalBaseUrl, type AppUrlEnv } from "@/lib/app-url";
import { verifySameOrigin } from "@/lib/csrf";

import { withRouteLimit } from "@/lib/abuse/route-limit";
export const runtime = "nodejs";

const forgotPasswordSchema = z.object({
  email: z.string().email("Enter a valid email address."),
});

// The one response users see whether or not the address is registered.
const GENERIC_RESPONSE = {
  message: "If an account exists for that email, a password-reset link is on its way.",
};

async function postWithoutLimit(request: Request): Promise<Response> {
  // Issue 353: another website's page cannot send reset emails through a visitor.
  const foreign = verifySameOrigin(request);
  if (foreign) return foreign;

  const rate = await checkAuthRateLimit(
    AUTH_RATE_LIMITS.forgotPassword,
    request.headers,
  );
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please try again shortly." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } },
    );
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Request body must be valid JSON." },
      { status: 400 },
    );
  }

  const parsed = forgotPasswordSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request." },
      { status: 400 },
    );
  }

  // NOT `new URL(request.url).origin` — that is the caller's Host header, and a
  // forged one mints a REAL reset token inside a link pointing at the attacker.
  // See lib/app-url.ts.
  const baseUrl = canonicalBaseUrl(
    process.env as AppUrlEnv,
    new URL(request.url).origin,
  );
  // Nothing about the address is looked at before this answer goes (issue 1417).
  requestPasswordResetAfterAnswer(catalogDb, parsed.data.email, { baseUrl });

  return NextResponse.json(GENERIC_RESPONSE);
}

// The route limit and escalation (app-business-core issues 787 and 748).
export const POST = withRouteLimit("auth.password-reset", postWithoutLimit);
