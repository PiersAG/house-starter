// The request key on a payment checkout (app-business-core issue 786; Matt Murphy #256:
// "attach a unique key to every request before creating a new job check if that key exists
// if it does return the existing job"). Stripe keeps an idempotency key for 24 hours: a
// second create with the same key answers with the first checkout session, never a second
// one. So a double click, or a retried request, opens one payment page, not two.
//
// The browser's pay buttons send their own key in the `Idempotency-Key` header, made once
// per button (app/reactivate/ReactivateActions.tsx). A request without one (an older page,
// or a script) gets a key for this account, this price and this minute. Either way the key
// Stripe sees is a hash scoped to the account and to what is bought, so one account's key
// can never name another account's checkout, and no id of ours reaches Stripe in it.

import "server-only";

import { createHash } from "node:crypto";

/** The header the pay buttons send. */
export const REQUEST_KEY_HEADER = "idempotency-key";

const CLIENT_KEY = /^[A-Za-z0-9_-]{8,100}$/;

export type RequestKey = { ok: true; key: string } | { ok: false; status: 400; error: string };

export function checkoutRequestKey(
  request: Request,
  userId: string,
  what: string,
  now: Date = new Date(),
): RequestKey {
  const sent = request.headers.get(REQUEST_KEY_HEADER);
  let source: string;
  if (sent !== null) {
    if (!CLIENT_KEY.test(sent)) return { ok: false, status: 400, error: "Please reload the page and try again." };
    source = `client:${sent}`;
  } else {
    source = `minute:${Math.floor(now.getTime() / 60_000)}`;
  }
  const digest = createHash("sha256").update(`checkout:v1\n${userId}\n${what}\n${source}`).digest("hex");
  return { ok: true, key: `checkout-${digest}` };
}
