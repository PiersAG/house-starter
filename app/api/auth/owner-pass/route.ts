// GET /api/auth/owner-pass?pass=… — the factory owner's one-tap sign-in to a
// TEST VERSION (app-business-core issue 1477; CEO approval 13-14 Dec 2026, issues
// 1484 and 1490). The factory dashboard, where the owner is signed in with a
// password and a two-step code, signs a short pass for this preview's address
// and sends the browser here; the "owner-pass" sign-in in lib/auth.ts checks it
// (lib/owner-pass.ts) and signs the owner in through the normal session path.
//
// In the live app, or a preview with no owner account, this answers 404 before
// reading anything: production's sign-in is untouched. The route limit runs
// first, as on the sign-in form; a refused pass is scored as a refused sign-in
// and answered in plain words, never with a reason that would help a guesser.

import { headers } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { AuthError } from "next-auth";
import { guardRouteAction, recordBehaviour, ROUTE_LIMIT_MESSAGE } from "@/lib/abuse/route-limit";
import { signIn } from "@/lib/auth";
import { mfaSignInReason } from "@/lib/mfa/sign-in";
import { ownerPassOn } from "@/lib/owner-pass";
import { ensureDeviceCookie } from "@/lib/session/context";
import { parseQuery } from "@/lib/validation/input";
import { z } from "zod";

export const dynamic = "force-dynamic";

// A pass is a signed token; a longer one than any we make is refused as a wrong one is.
const passQuery = z.object({ pass: z.string().max(4096).optional() });

const plain = (status: number, body: string) =>
  new NextResponse(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });

export async function GET(req: NextRequest) {
  if (!ownerPassOn(process.env)) return plain(404, "Not found");
  if (await guardRouteAction("auth.signin")) return plain(429, ROUTE_LIMIT_MESSAGE);
  const asked = parseQuery(passQuery, req.nextUrl.searchParams);
  const pass = asked.ok ? (asked.data.pass ?? "") : "";
  // This browser's device id, for the device list and the sign-in risk checks.
  await ensureDeviceCookie();
  try {
    await signIn("owner-pass", { pass, redirectTo: "/dashboard" });
  } catch (error) {
    if (error instanceof AuthError) {
      if (mfaSignInReason(error)) {
        // The owner turned the second factor on in this test version: a pass
        // never stands in for that code, so the normal sign-in page is the way.
        return plain(
          401,
          "Two-step sign-in is on for the owner in this test version. Sign in on its sign-in page with your password and code.",
        );
      }
      await recordBehaviour(await headers(), "auth_refused");
      return plain(
        401,
        "This sign-in link has ended or was already used. Open the app again from the factory dashboard.",
      );
    }
    // The redirect after a successful sign-in: Next.js needs it to bubble up.
    throw error;
  }
  return NextResponse.redirect(new URL("/dashboard", req.url), 303);
}
