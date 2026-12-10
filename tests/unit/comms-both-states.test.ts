// @vitest-environment node
//
// Messaging in BOTH states (app-business-core issue 402; capability-model-spec R2/R3: "any
// new capability ships behind its flag, with both-states tests, in the same PR").
// Posture-aware: the capability-matrix job runs this file with `comms` flipped ON and OFF
// (scripts/set-flag.mjs), so each leg proves its own half.
//
//   OFF → every messaging route and its page answer 404 before any sign-in check, signed
//         in or not; its settings are hidden.
//   ON  → the owner's routes answer 401 signed out and 403 for a write without this
//         session's request token; a client's link that is not one finds nothing, and a
//         form from another website is refused.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, statSync } from "node:fs";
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
import { POST as threadsPOST } from "@/app/api/messages/threads/route";
import { POST as threadPOST, DELETE as threadDELETE } from "@/app/api/messages/threads/[id]/route";
import { POST as readPOST } from "@/app/api/messages/threads/[id]/read/route";
import { POST as linkPOST } from "@/app/api/messages/threads/[id]/link/route";
import { POST as contactPOST } from "@/app/api/messages/contact-link/route";
import { GET as clientGET, POST as clientPOST } from "@/app/api/messages/c/[token]/route";
import MessagesPage from "@/app/dashboard/messages/page";

const ON = enabledCapabilities.comms === true;
const BASE = "https://app.test";
const ID = "00000000-0000-4000-8000-000000000000";
const TOKEN = "A".repeat(43);
const params = <T>(p: T) => ({ params: Promise.resolve(p) });
const OWNER = { user: { id: "u1", email: "owner@example.com", sessionId: "s1", tenantId: "t1" } };

const OWNER_CALLS: [string, () => Response | Promise<Response>][] = [
  ["POST /api/messages/threads", () => threadsPOST(new Request(`${BASE}/api/messages/threads`, { method: "POST", body: "{}" }))],
  ["POST /api/messages/threads/[id]", () => threadPOST(new Request(`${BASE}/api/messages/threads/${ID}`, { method: "POST", body: "{}" }), params({ id: ID }))],
  ["DELETE /api/messages/threads/[id]", () => threadDELETE(new Request(`${BASE}/api/messages/threads/${ID}`, { method: "DELETE" }), params({ id: ID }))],
  ["POST /api/messages/threads/[id]/read", () => readPOST(new Request(`${BASE}/api/messages/threads/${ID}/read`, { method: "POST" }), params({ id: ID }))],
  ["POST /api/messages/threads/[id]/link", () => linkPOST(new Request(`${BASE}/api/messages/threads/${ID}/link`, { method: "POST" }), params({ id: ID }))],
  ["POST /api/messages/contact-link", () => contactPOST(new Request(`${BASE}/api/messages/contact-link`, { method: "POST" }))],
];
const CLIENT_CALLS: [string, () => Response | Promise<Response>][] = [
  ["GET /api/messages/c/[token]", () => clientGET(new Request(`${BASE}/api/messages/c/${TOKEN}`), params({ token: TOKEN }))],
  ["POST /api/messages/c/[token]", () => clientPOST(new Request(`${BASE}/api/messages/c/${TOKEN}`, { method: "POST", body: new URLSearchParams({ body: "hi" }) }), params({ token: TOKEN }))],
];

beforeEach(() => {
  session.value = null;
});

describe(`messaging, posture: comms ${ON ? "ON" : "OFF"}`, () => {
  it("every messaging route and page sits under the capability's registered prefixes", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
    const served = [...files("app/api/messages"), ...files("app/dashboard/messages")]
      .filter((f) => /\/(route\.ts|page\.tsx)$/.test(f))
      .map((f) => "/" + relative("app", f).replace(/\/(route\.ts|page\.tsx)$/, ""));
    expect(served.length).toBe(7);
    for (const path of served) {
      expect(CAPABILITY_ROUTES.comms.some((p) => path === p || path.startsWith(`${p}/`)), path).toBe(true);
      expect(isPathDisabledByCapability(path), path).toBe(!ON);
    }
  });

  it(ON ? "its settings are visible" : "its settings are hidden", () => {
    const keys = ALL_DEFINITIONS.filter((d) => d.requiresFlag === "comms").map((d) => d.key);
    expect(keys.length).toBe(6);
    const visible = new Set(visibleDefinitions(false).map((d) => d.key));
    for (const k of keys.filter((k) => ALL_DEFINITIONS.find((d) => d.key === k)?.clientScoped !== true)) {
      expect(visible.has(k), k).toBe(ON);
    }
  });

  it("comms is built, and the template ships it off", () => {
    expect(builtCapabilities.comms).toBe(true);
  });

  if (!ON) {
    it.each([...OWNER_CALLS, ...CLIENT_CALLS])("%s answers 404 signed in, before anything else runs", async (_name, call) => {
      session.value = OWNER;
      const res = await call();
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Not found." });
    });

    it("the Messages page is not found", async () => {
      session.value = OWNER;
      await expect(MessagesPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_NOT_FOUND");
    });
  } else {
    it.each(OWNER_CALLS)("%s answers 401 signed out", async (_name, call) => {
      const res = await call();
      expect(res.status).toBe(401);
    });

    it.each(OWNER_CALLS)("%s refuses a write without this session's request token", async (_name, call) => {
      session.value = OWNER;
      process.env.AUTH_SECRET ??= "test-secret-for-the-request-token";
      const res = await call();
      expect(res.status).toBe(403);
    });

    it("a client's link that is not one finds nothing, without signing in", async () => {
      const res = await clientGET(new Request(`${BASE}/api/messages/c/not-a-token`), params({ token: "not-a-token" }));
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toMatch(/text\/html/);
      expect(await res.text()).toMatch(/not valid/);
    });

    it("a client's form from another website is refused", async () => {
      const res = await clientPOST(
        new Request(`${BASE}/api/messages/c/${TOKEN}`, { method: "POST", headers: { origin: "https://evil.example" }, body: new URLSearchParams({ body: "hi" }) }),
        params({ token: TOKEN }),
      );
      expect(res.status).toBe(403);
    });
  }
});
