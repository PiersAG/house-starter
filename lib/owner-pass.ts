// The owner's one-tap sign-in to a test version (app-business-core issue 1477).
//
// WHY. The factory owner account is seeded with no usable password
// (lib/owner-seed.ts), and a test version only logs its emails, so the owner
// could never sign in to a preview: the reset email never arrives. The CEO
// approved (13-14 Dec 2026, app-business-core issues 1484 and 1490) a one-tap
// owner sign-in from the factory dashboard, on test versions only.
//
// HOW. The owner is already signed in to the factory dashboard with an account,
// a password and a two-step code. The dashboard signs a short pass for one
// app's preview address and sends the browser to /api/auth/owner-pass there.
// This module checks that pass; the sign-in kernel (lib/auth.ts, the
// "owner-pass" sign-in) then signs the owner in through the same session path
// as a password sign-in (same session record, same second-factor rule, same
// tenant routing). The pass:
//
//   - is `ao1.<payload>.<signature>` (base64url), signed with Ed25519 over the
//     text `ao1.<payload>`. The key is the factory dashboard's pass key: only
//     the live dashboard can make it (it is stretched from the dashboard's
//     sign-in secret), and its PUBLIC half below can only check a pass, never
//     make one, so it is safe in this public template. The dashboard's own
//     look-only preview passes are `pp1.` with scope "look-only"; this module
//     accepts only `ao1.` with scope "app-owner", and the dashboard refuses any
//     pass that is not its own, so neither can stand in for the other;
//   - names the owner's email (it must be this app's OWNER_EMAIL) and the one
//     preview address it opens (it must be the address the request came to);
//   - lasts at most PASS_MAX_S seconds and is spent on first use;
//   - works only on a preview deployment (VERCEL_ENV "preview"), with the owner
//     account configured. In the live app the route answers 404, whatever else
//     is set: production's sign-in is untouched.
//
// Plain functions, no server import, so every rule is unit-tested on its own
// (tests/unit/owner-pass.test.ts, 100% per-file coverage in vitest.config.ts).

/** The factory dashboard's pass key, public half (base64url, 32 bytes). It
 *  changes only when the dashboard's sign-in secret is replaced; the dashboard
 *  shows the current one at /api/check/preview-pass-key. */
export const FACTORY_PASS_PUBLIC_KEY = "0ADA8xXPrRruBMt-aThO_c0teUq3bY4zCJknlxuE76A";

/** The pass's prefix and scope: an owner sign-in to an app's test version. */
export const PASS_PREFIX = "ao1";
export const PASS_SCOPE = "app-owner";

/** The longest life a pass may claim (the dashboard makes them for 2 minutes). */
export const PASS_MAX_S = 5 * 60;

/** Where the dashboard sends the browser. */
export const OWNER_PASS_PATH = "/api/auth/owner-pass";

const MAX_PASS = 2048;
const CLOCK_SKEW_MS = 60 * 1000;
const JTI = /^[A-Za-z0-9_-]{16,64}$/;

/** VERCEL_ENV and OWNER_EMAIL are read; the caller passes the server environment. */
export type OwnerPassEnv = Readonly<Record<string, string | undefined>>;

/** On a preview deployment with an owner account only. Never in the live app. */
export function ownerPassOn(env: OwnerPassEnv): boolean {
  return (env.VERCEL_ENV ?? "").trim() === "preview" && ownerEmail(env) !== "";
}

/** The app's owner address (OWNER_EMAIL), trimmed and lower-cased, or "". */
export function ownerEmail(env: OwnerPassEnv): string {
  return (env.OWNER_EMAIL ?? "").trim().toLowerCase();
}

/** The address a request came to, from its Host header: lower-cased, no port. */
export function requestHost(host: string | null | undefined): string {
  return String(host ?? "")
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "");
}

export interface CheckedPass {
  email: string;
  jti: string;
  /** When the pass ends, epoch milliseconds. */
  exp: number;
}

function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("not base64url");
  return new Uint8Array(Buffer.from(s, "base64url"));
}

/**
 * The pass's holder, or null: no key, a malformed or forged pass, the wrong
 * prefix or scope, another owner, another address, expired, issued in the
 * future, or longer than PASS_MAX_S.
 */
export async function checkOwnerPass(
  publicKey: string,
  pass: unknown,
  want: { email: string; host: string; now?: number },
): Promise<CheckedPass | null> {
  const now = want.now ?? Date.now();
  if (!publicKey || typeof pass !== "string" || pass.length > MAX_PASS) return null;
  if (!want.email || !want.host) return null;
  const parts = pass.split(".");
  if (parts.length !== 3 || parts[0] !== PASS_PREFIX) return null;
  let claims: Record<string, unknown>;
  try {
    const raw = fromB64url(publicKey);
    const sig = fromB64url(parts[2]);
    if (raw.length !== 32 || sig.length !== 64) return null;
    const key = await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
    const signed = new TextEncoder().encode(`${PASS_PREFIX}.${parts[1]}`);
    if (!(await crypto.subtle.verify({ name: "Ed25519" }, key, sig, signed))) return null;
    claims = JSON.parse(new TextDecoder().decode(fromB64url(parts[1]))) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!claims || typeof claims !== "object") return null;
  if (claims.v !== 1 || claims.scope !== PASS_SCOPE) return null;
  if (typeof claims.sub !== "string" || claims.sub.trim().toLowerCase() !== want.email) return null;
  if (typeof claims.host !== "string" || claims.host.trim().toLowerCase() !== want.host) return null;
  if (typeof claims.jti !== "string" || !JTI.test(claims.jti)) return null;
  const iat = Number(claims.iat);
  const exp = Number(claims.exp);
  if (!Number.isFinite(iat) || !Number.isFinite(exp)) return null;
  if (exp - iat > PASS_MAX_S * 1000 || iat > now + CLOCK_SKEW_MS || !(exp > now)) return null;
  return { email: want.email, jti: claims.jti, exp };
}

/** The store calls spending a pass needs (lib/rate-limit.ts CounterStore). */
export interface SpendStore {
  add(key: string, amount: number, windowSeconds: number): Promise<number>;
  holdUntil(key: string, untilEpochSeconds: number): Promise<void>;
  heldUntil(key: string): Promise<number>;
}

/**
 * Spend a checked pass: true the first time, false ever after. A pass already
 * marked spent is refused; otherwise it is counted (a day's window, so only a
 * window ending inside a pass's minutes could count it twice) and marked spent
 * until it ends, which the next use reads first. A store failure throws: the
 * sign-in fails rather than let a pass be used twice.
 */
export async function spendOwnerPass(store: SpendStore, pass: CheckedPass, now = Date.now()): Promise<boolean> {
  const key = `owner-pass:${pass.jti}`;
  if ((await store.heldUntil(key)) * 1000 > now) return false;
  const uses = await store.add(key, 1, 24 * 60 * 60);
  await store.holdUntil(key, Math.ceil(pass.exp / 1000) + 60);
  return uses === 1;
}
