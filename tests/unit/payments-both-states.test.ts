// @vitest-environment node
//
// Client payments in BOTH states (app-business-core issue 401; capability-model-spec R2/R3:
// "any new capability ships behind its flag, with both-states tests, in the same PR").
// Posture-aware: the capability-matrix job runs this file with `payments` flipped ON and
// OFF (scripts/set-flag.mjs), so each leg proves its own half.
//
//   OFF → every client-payments route and its page answer 404 before any sign-in check
//         or Stripe call, signed in or not; its settings are hidden.
//   ON  → the routes answer: 401 signed out, 403 for a write without this session's
//         request token, 400 for a Connect notice without a signature, 404 for a payment
//         link that is not one.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const session = vi.hoisted(() => ({ value: null as null | { user: { id: string; email: string; sessionId: string; tenantId: string } } }));
vi.mock("@/lib/auth", () => ({ auth: async () => session.value, signOut: async () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

import { builtCapabilities, enabledCapabilities } from "@/config/capabilities";
import { CAPABILITY_ROUTES, isPathDisabledByCapability } from "@/lib/capabilities/routes";
import { visibleDefinitions } from "@/lib/settings/service";
import { ALL_DEFINITIONS } from "@/lib/settings/registry";
import { POST as connectPOST } from "@/app/api/payments/connect/route";
import { GET as returnGET } from "@/app/api/payments/connect/return/route";
import { GET as refreshGET } from "@/app/api/payments/connect/refresh/route";
import { POST as requestsPOST } from "@/app/api/payments/requests/route";
import { POST as linkPOST } from "@/app/api/payments/requests/[id]/link/route";
import { GET as payGET } from "@/app/api/payments/pay/[token]/route";
import { POST as webhookPOST } from "@/app/api/payments/webhook/route";
import PaymentsPage from "@/app/dashboard/payments/page";

const ON = enabledCapabilities.payments === true;
const BASE = "https://app.test";
const ID = "00000000-0000-4000-8000-000000000000";
const TOKEN = "A".repeat(43);
const params = <T>(p: T) => ({ params: Promise.resolve(p) });

const CALLS: [string, () => Response | Promise<Response>][] = [
  ["POST /api/payments/connect", () => connectPOST(new Request(`${BASE}/api/payments/connect`, { method: "POST" }))],
  ["GET /api/payments/connect/return", () => returnGET(new Request(`${BASE}/api/payments/connect/return`))],
  ["GET /api/payments/connect/refresh", () => refreshGET(new Request(`${BASE}/api/payments/connect/refresh`))],
  ["POST /api/payments/requests", () => requestsPOST(new Request(`${BASE}/api/payments/requests`, { method: "POST", body: "{}" }))],
  ["POST /api/payments/requests/[id]/link", () => linkPOST(new Request(`${BASE}/api/payments/requests/${ID}/link`, { method: "POST" }), params({ id: ID }))],
  ["GET /api/payments/pay/[token]", () => payGET(new Request(`${BASE}/api/payments/pay/${TOKEN}`), params({ token: TOKEN }))],
  ["POST /api/payments/webhook", () => webhookPOST(new Request(`${BASE}/api/payments/webhook`, { method: "POST", body: "{}" }))],
];

beforeEach(() => {
  session.value = null;
});

describe(`client payments, posture: payments ${ON ? "ON" : "OFF"}`, () => {
  it("every client-payments route and page sits under the capability's registered prefixes", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
    const served = [...files("app/api/payments"), ...files("app/dashboard/payments")]
      .filter((f) => /\/(route\.ts|page\.tsx)$/.test(f))
      .map((f) => "/" + relative("app", f).replace(/\/(route\.ts|page\.tsx)$/, ""));
    expect(served.length).toBe(8);
    for (const path of served) {
      expect(CAPABILITY_ROUTES.payments.some((p) => path === p || path.startsWith(`${p}/`)), path).toBe(true);
      expect(isPathDisabledByCapability(path), path).toBe(!ON);
    }
  });

  it(ON ? "its settings are visible, the new due-soon line among them" : "its settings are hidden, the new due-soon line among them", () => {
    const keys = ALL_DEFINITIONS.filter((d) => d.requiresFlag === "payments").map((d) => d.key);
    expect(keys).toContain("billing.due_soon_days");
    const visible = new Set(visibleDefinitions(false).map((d) => d.key));
    for (const k of keys) expect(visible.has(k), k).toBe(ON);
  });

  if (!ON) {
    it.each(CALLS)("%s answers 404 signed in, before anything else runs", async (_name, call) => {
      session.value = { user: { id: "u1", email: "owner@example.com", sessionId: "s1", tenantId: "t1" } };
      const res = await call();
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Not found." });
    });

    it("the payments page is not found", async () => {
      session.value = { user: { id: "u1", email: "owner@example.com", sessionId: "s1", tenantId: "t1" } };
      await expect(PaymentsPage()).rejects.toThrow("NEXT_NOT_FOUND");
    });
  } else {
    it.each(CALLS.filter(([n]) => !/pay\/|webhook/.test(n)))("%s answers 401 signed out", async (_name, call) => {
      const res = await call();
      expect(res.status).toBe(401);
    });

    it.each(CALLS.filter(([n]) => n.startsWith("POST") && !/webhook/.test(n)))("%s refuses a write without this session's request token", async (_name, call) => {
      session.value = { user: { id: "u1", email: "owner@example.com", sessionId: "s1", tenantId: "t1" } };
      process.env.AUTH_SECRET ??= "test-secret-for-the-request-token";
      const res = await call();
      expect(res.status).toBe(403);
    });

    it("the Connect webhook refuses a notice with no signature", async () => {
      const name = ["STRIPE", "CONNECT", "WEBHOOK", "SECRET"].join("_");
      const saved = process.env[name];
      process.env[name] = "whsec_test_only_not_a_real_secret";
      try {
        const res = await webhookPOST(new Request(`${BASE}/api/payments/webhook`, { method: "POST", body: "{}" }));
        expect(res.status).toBe(400);
      } finally {
        if (saved === undefined) delete process.env[name];
        else process.env[name] = saved;
      }
    });

    it("a payment link that is not one finds nothing, without signing in", async () => {
      const res = await payGET(new Request(`${BASE}/api/payments/pay/not-a-token`), params({ token: "not-a-token" }));
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toMatch(/text\/html/);
      expect(await res.text()).toMatch(/not valid/);
    });

    it("a client back from Stripe's page without paying is told so, not sent back to Stripe", async () => {
      const res = await payGET(new Request(`${BASE}/api/payments/pay/${TOKEN}?result=cancelled`), params({ token: TOKEN }));
      expect(res.status).toBe(200);
      expect(await res.text()).toMatch(/Nothing has been taken/);
    });
  }
});

describe("client payments is built only with its Stripe calls installed", () => {
  // The calls and their rows in the gate-locked permission list land together, in one
  // CEO-run step (rule 22); until then the capability is not built, so no switch for it
  // is offered (config/capabilities.ts).
  it("builtCapabilities.payments is true exactly when lib/payments/stripe-calls.ts holds the real calls", () => {
    const stub = readFileSync("lib/payments/stripe-calls.ts", "utf8").includes("NOT YET\n// INSTALLED");
    // The matrix's ON leg marks the capability built in its throwaway checkout
    // (scripts/set-flag.mjs), so the rule is read in the committed posture only.
    if (ON) expect(builtCapabilities.payments).toBe(true);
    else expect(builtCapabilities.payments).toBe(!stub);
  });
});
