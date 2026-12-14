// Full NextAuth config (Node.js runtime — not edge-safe).
// Import { auth, signIn, signOut, handlers } from here in server components and actions.
// Never import from next-auth/react — use server actions for all auth operations.
//
// EXTENSION POINT: replace the stub authorize() with a real DB lookup using your schema.
//
// TENANT ROUTING (ADR-023). authorize() runs against the CATALOG — the shared
// control-plane database that holds identity, sessions and billing. That is what
// makes per-tenant login possible at all: the credential is what tells us which
// tenant to open, so the credential cannot live in the tenant's own database.
// On success the account's tenant is resolved (and provisioned if this account
// has never had one), and the tenant id is put on the JWT. Every later request
// reads it from the session, never from the caller — see lib/tenant-context.ts.
// A sign-in that cannot resolve a tenant FAILS: no session is issued, rather
// than one that would later fall back to some default database.
//
// The `callbacks` block below FULLY REPLACES authConfig.callbacks in the
// NextAuth spread (a `callbacks` key overwrites, it does not merge). It must
// therefore reproduce authConfig's remember-me session-length logic AND add
// the renewal-time revocation check — see lib/revoked-sessions.ts. The
// revocation DB read runs at most once per RENEW_AFTER_SECONDS window (never
// per page load) and only in this Node.js instance; the edge middleware keeps
// using authConfig's minimal, DB-free jwt callback.

import "server-only";

import NextAuth from "next-auth";
import type { JWT } from "next-auth/jwt";
import Credentials from "next-auth/providers/credentials";
import { z } from "zod";
import { authConfig } from "@/auth.config";
import { catalogDb } from "@/lib/catalog";
import { getTenancyMode } from "@/lib/db";
import { ensureTenantForUser } from "@/lib/tenant/provisioner";
import { SHARED_TENANT_ID } from "@/lib/tenant-context";
import { getUserByEmail } from "@/lib/users";
import { isDeactivated } from "@/lib/privacy/deactivation";
import { verifyPassword } from "@/lib/password";
import {
  AUTH_RATE_LIMITS,
  AuthRateLimitError,
  checkAccountRateLimit,
  guardAuthAttempt,
} from "@/lib/auth-rate-limit";
import { loadSecretBoxKey } from "@/lib/crypto/secret-box";
import { resolveSignInFactor } from "@/lib/mfa/enrollment";
import { MfaSignInError, submittedCode } from "@/lib/mfa/sign-in";
import {
  handleTokenRenewal,
  isSessionBeforeUserCutoff,
  isSessionRevoked,
  readSessionRole,
  recordSignOut,
  RENEW_AFTER_SECONDS,
  revokeSession,
} from "@/lib/revoked-sessions";
import { checkSessionRecord, onSessionStart } from "@/lib/session/hooks";
import { sessionMaxAge } from "@/lib/session/lifetime";
import {
  FACTORY_PASS_PUBLIC_KEY,
  checkOwnerPass,
  ownerEmail,
  ownerPassOn,
  requestHost,
  spendOwnerPass,
} from "@/lib/owner-pass";
import { getRateLimiter } from "@/lib/rate-limit";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  // Auth.js serialises every credential to a string before it reaches
  // authorize(), so an omitted/unchecked "remember me" arrives as the string
  // "undefined" or "null" rather than a real boolean. Accept any string and
  // treat only the literal "on" as opt-in — never reject the login over it.
  rememberMe: z.string().optional(),
  // The second-factor code (SEC.15), when the form is at the code step. Same
  // stringified-absence problem as rememberMe — read through submittedCode().
  code: z.string().optional(),
});

export const { handlers, signIn, signOut, auth } = NextAuth({
  ...authConfig,
  providers: [
    Credentials({
      async authorize(credentials) {
        // THROTTLE FIRST, before the credential is even parsed — and HERE
        // rather than in app/login/actions.ts. The NextAuth credentials
        // endpoint (/api/auth/callback/credentials) is publicly reachable, so
        // a guard sitting only in the server action would be bypassed by
        // posting straight at it: a limit on the door nobody has to use.
        // authorize() is the one path both surfaces come through.
        //
        // Throwing (rather than returning null) is deliberate: null means
        // "wrong credentials", and telling a throttled user their password is
        // wrong sends them to the reset flow, which makes it worse. The login
        // action maps this back to a plain "too many attempts" message.
        const rate = await guardAuthAttempt(AUTH_RATE_LIMITS.login);
        if (!rate.allowed) throw new AuthRateLimitError(rate.retryAfterSeconds);

        const parsed = loginSchema.safeParse(credentials);
        if (!parsed.success) return null;

        const user = await getUserByEmail(catalogDb, parsed.data.email);
        if (!user) return null;
        // A closed account (issue 722) is refused like an unknown one: its owner
        // asked to delete it, so no password opens it again (lib/privacy/deactivation.ts).
        if (isDeactivated(user)) return null;

        const valid = await verifyPassword(
          parsed.data.password,
          user.passwordHash,
        );
        if (!valid) return null;

        // SECOND FACTOR (SEC.15). HERE, on the shared path, for the same reason
        // the throttle is: the public credentials endpoint would bypass a check
        // that sat only in a route or in the login action. AFTER the password, so
        // a wrong password never reveals whether MFA is on; BEFORE the tenant is
        // resolved, so a sign-in that stops here never opens a tenant database.
        // No session exists until this passes. Throwing (not returning null)
        // lets the login form ask for the code instead of reporting a wrong
        // password — see lib/mfa/sign-in.ts.
        const code = submittedCode(parsed.data.code);
        if (code) {
          for (const rate of [
            await guardAuthAttempt(AUTH_RATE_LIMITS.mfaVerify),
            await checkAccountRateLimit(AUTH_RATE_LIMITS.mfaVerify, user.id),
          ]) {
            if (!rate.allowed) throw new AuthRateLimitError(rate.retryAfterSeconds);
          }
        }
        const factor = await resolveSignInFactor(catalogDb, {
          userId: user.id,
          code,
          getKey: () => loadSecretBoxKey(),
        });
        if (factor.status === "code_required") throw new MfaSignInError("mfa_code_required");
        if (factor.status === "invalid") throw new MfaSignInError("mfa_code_invalid");
        if (factor.status === "totp_locked") throw new MfaSignInError("mfa_totp_locked");
        // ANTI-LOCKOUT: an owner who has not enrolled is signed in and MARKED,
        // never refused — enrollment needs a session. Slice 3 enforces the mark.
        const mfa =
          factor.status === "verified"
            ? "verified"
            : factor.status === "enroll_required"
              ? "enroll_required"
              : "none";

        // Resolve the tenant BEFORE the session exists. In per-tenant mode this
        // provisions one on first use (the seeded owner account has none), so an
        // account can always reach its own data. A failure here is a failed
        // sign-in — deliberately, since a session without a tenant could only
        // ever be served the wrong database or none.
        const tenantId =
          getTenancyMode() === "shared"
            ? SHARED_TENANT_ID
            : await ensureTenantForUser(user.id, { label: user.email });

        return {
          id: user.id,
          email: user.email,
          name: user.name ?? undefined,
          rememberMe: parsed.data.rememberMe === "on",
          tenantId,
          // The role claim, read from the catalog user row. Column default is
          // 'owner' and today one account = one tenant, so every caller is one;
          // the claim exists so the owner-only writes are already marked when
          // sub-users arrive. See lib/authz.ts.
          role: user.role,
          // Second-factor state (SEC.15) — see types/next-auth.d.ts.
          mfa,
        };
      },
    }),
    // OWNER PASS (app-business-core issue 1477; CEO approval 13-14 Dec 2026,
    // issues 1484 and 1490): the factory owner's one-tap sign-in to a TEST
    // VERSION, from the factory dashboard, where the owner is already signed in
    // with a password and a two-step code. The seeded owner has no usable
    // password (lib/owner-seed.ts) and a test version only logs its emails, so
    // without this the owner could never sign in to a preview.
    //
    // ONLY ON A PREVIEW, ONLY THE OWNER, ONCE. The pass's rules are in
    // lib/owner-pass.ts: signed by the dashboard's key (checked with its public
    // half), for this app's OWNER_EMAIL and the address the request came to, at
    // most five minutes old, and spent on first use in the shared store. In the
    // live app this returns null before reading anything, so production's
    // sign-in is exactly the password sign-in above. Every other rule is the
    // password sign-in's: the throttle first, a closed account refused, the
    // second factor (an owner who turned it on is asked for the code on the
    // normal sign-in page), and the tenant resolved before the session exists.
    Credentials({
      id: "owner-pass",
      name: "Owner pass",
      credentials: { pass: {} },
      async authorize(credentials, request) {
        if (!ownerPassOn(process.env)) return null;
        const rate = await guardAuthAttempt(AUTH_RATE_LIMITS.login);
        if (!rate.allowed) throw new AuthRateLimitError(rate.retryAfterSeconds);

        const pass = await checkOwnerPass(
          FACTORY_PASS_PUBLIC_KEY,
          (credentials as { pass?: unknown } | undefined)?.pass,
          { email: ownerEmail(process.env), host: requestHost(request?.headers?.get("host")) },
        );
        if (!pass) return null;
        // Spent before anything else is read, so a refused or failed sign-in
        // still uses the pass up. A store failure throws: no second use.
        if (!(await spendOwnerPass(getRateLimiter(), pass))) return null;

        const user = await getUserByEmail(catalogDb, (process.env.OWNER_EMAIL ?? "").trim());
        if (!user || isDeactivated(user)) return null;

        const factor = await resolveSignInFactor(catalogDb, {
          userId: user.id,
          code: "",
          getKey: () => loadSecretBoxKey(),
        });
        if (factor.status === "code_required") throw new MfaSignInError("mfa_code_required");
        if (factor.status !== "not_required" && factor.status !== "enroll_required") return null;

        const tenantId =
          getTenancyMode() === "shared"
            ? SHARED_TENANT_ID
            : await ensureTenantForUser(user.id, { label: user.email });

        return {
          id: user.id,
          email: user.email,
          name: user.name ?? undefined,
          // Stay signed in on this device for the app's normal "remember me"
          // length (config/sessions.ts), as the ticket asks.
          rememberMe: true,
          tenantId,
          role: user.role,
          mfa: factor.status === "enroll_required" ? "enroll_required" : "none",
        };
      },
    }),
  ],
  callbacks: {
    // Route protection is enforced explicitly in middleware.ts; returning true
    // here keeps NextAuth from additionally short-circuiting the request.
    authorized() {
      return true;
    },

    async jwt({ token, user }) {
      // Sign-in pass (user present): this callbacks object replaces
      // authConfig.callbacks, so we must set BOTH the remember-me session
      // length AND the revocation identifiers here.
      if (user?.id) {
        token.id = user.id;
        // The tenant claim — the whole point of the sign-in pass in per-tenant
        // mode. Everything downstream reads it from here.
        token.tenantId = (user as { tenantId?: string }).tenantId;
        // Carried alongside the tenant claim, and for the same reason: the two
        // jwt callbacks (here and in auth.config.ts, which the Edge middleware
        // runs) must mint the same token shape, or a claim would appear and
        // disappear depending on which runtime last touched the cookie.
        token.role = (user as { role?: string }).role;
        // The second-factor claim. Minted identically by auth.config.ts's Edge
        // callback — the two must agree or the claim flickers by runtime.
        token.mfa = (user as { mfa?: JWT["mfa"] }).mfa ?? "none";
        const rememberMe = (user as { rememberMe?: boolean }).rememberMe ?? false;
        token.rememberMe = rememberMe;
        // The session's life comes from the one session setting
        // (config/sessions.ts SESSION_POLICY, CEO decision #559).
        token.maxAge = sessionMaxAge(rememberMe);
        token.sessionId = crypto.randomUUID();
        token.renewAfter = Math.floor(Date.now() / 1000) + RENEW_AFTER_SECONDS;
        token.authTime = Math.floor(Date.now() / 1000);
        // The session record (lib/session/hooks.ts; #506, #519): the cap on
        // devices and the new-device alert. Never throws.
        await onSessionStart(catalogDb, token);
        return token;
      }

      // Subsequent requests: renewal + optional revocation check. One DB hit
      // per RENEW_AFTER_SECONDS window, not per page load. The fifth argument
      // re-reads the role from the catalog at that same renewal (#527), and at
      // a role change replaces the session id and revokes the old one (#798) —
      // see lib/revoked-sessions.ts.
      const now = Math.floor(Date.now() / 1000);
      return handleTokenRenewal(
        token,
        (jti) => isSessionRevoked(catalogDb, jti),
        now,
        (userId, authTime) => isSessionBeforeUserCutoff(catalogDb, userId, authTime),
        {
          readRole: (userId) => readSessionRole(catalogDb, userId),
          revoke: (jti, userId) => revokeSession(catalogDb, jti, userId),
        },
        // The session record (#506, #519, #741): a removed device, impossible
        // travel, the risk score and the strict policy's fixed life.
        (t, nowSeconds) => checkSessionRecord(catalogDb, t, nowSeconds),
      );
    },

    session({ session, token }) {
      const id = (token.id ?? token.sub) as string | undefined;
      if (id) session.user.id = id;
      // The tenant claim, surfaced for lib/tenant-context.ts. Absent on a
      // session minted before this claim existed — requireTenantId() then
      // refuses the request rather than guessing a database.
      if (token.tenantId) {
        session.user.tenantId = token.tenantId as string;
      }
      // Absent on a pre-claim session — lib/authz.ts then refuses rather than
      // assuming ownership.
      if (token.role) {
        session.user.role = token.role as string;
      }
      // Absent on a pre-claim session — anything enforcing MFA treats absent as
      // NOT verified.
      if (token.mfa) session.user.mfa = token.mfa;
      // Expose sessionId so a signOut action can write the revocation record.
      if (token.sessionId) {
        session.user.sessionId = token.sessionId as string;
      }
      return session;
    },
  },
  events: {
    // Sign-out writes the revocation record for this session's jti, so the
    // renewal-time check in the jwt callback above refuses the token. Written
    // to the CATALOG, where isSessionRevoked() reads it. recordSignOut never
    // throws, so a failed write cannot break sign-out — see lib/revoked-sessions.ts.
    async signOut(message) {
      await recordSignOut(catalogDb, message);
    },
  },
});
