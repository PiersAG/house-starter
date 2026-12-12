// @vitest-environment node
//
// Booking in BOTH states (app-business-core issue 371; capability-model-spec R2/R3: "any new
// capability ships behind its flag, with both-states tests, in the same PR"). Posture-aware: the
// capability-matrix job runs this file with `booking` flipped ON and OFF (scripts/set-flag.mjs),
// so each leg proves its own half.
//
//   OFF → every booking route and its page answer 404 before any sign-in check, signed in or
//         not — the clients' links, the calendar feed and the open page included; its settings
//         are hidden.
//   ON  → the owner's routes answer 401 signed out and 403 for a write without this session's
//         request token; a link that is not one finds nothing, and a form from another website
//         is refused.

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
import { POST as bookingsPOST } from "@/app/api/bookings/route";
import { POST as setupPOST } from "@/app/api/bookings/setup/route";
import { POST as onePOST } from "@/app/api/bookings/[id]/route";
import { GET as clientGET, POST as clientPOST } from "@/app/api/bookings/c/[token]/route";
import { GET as publicGET, POST as publicPOST } from "@/app/api/bookings/p/[token]/route";
import { GET as icsGET } from "@/app/api/bookings/ics/[token]/route";
import BookingsPage from "@/app/dashboard/bookings/page";

const ON = enabledCapabilities.booking === true;
const BASE = "https://app.test";
const ID = "00000000-0000-4000-8000-000000000000";
const TOKEN = "A".repeat(43);
const params = <T>(p: T) => ({ params: Promise.resolve(p) });
const OWNER = { user: { id: "u1", email: "owner@example.com", sessionId: "s1", tenantId: "t1" } };
const form = () => new URLSearchParams({ action: "book" });

const OWNER_CALLS: [string, () => Response | Promise<Response>][] = [
  ["POST /api/bookings", () => bookingsPOST(new Request(`${BASE}/api/bookings`, { method: "POST", body: "{}" }))],
  ["POST /api/bookings/setup", () => setupPOST(new Request(`${BASE}/api/bookings/setup`, { method: "POST", body: "{}" }))],
  ["POST /api/bookings/[id]", () => onePOST(new Request(`${BASE}/api/bookings/${ID}`, { method: "POST", body: "{}" }), params({ id: ID }))],
];
const LINK_CALLS: [string, () => Response | Promise<Response>][] = [
  ["GET /api/bookings/c/[token]", () => clientGET(new Request(`${BASE}/api/bookings/c/${TOKEN}`), params({ token: TOKEN }))],
  ["POST /api/bookings/c/[token]", () => clientPOST(new Request(`${BASE}/api/bookings/c/${TOKEN}`, { method: "POST", body: form() }), params({ token: TOKEN }))],
  ["GET /api/bookings/p/[token]", () => publicGET(new Request(`${BASE}/api/bookings/p/${TOKEN}`), params({ token: TOKEN }))],
  ["POST /api/bookings/p/[token]", () => publicPOST(new Request(`${BASE}/api/bookings/p/${TOKEN}`, { method: "POST", body: form() }), params({ token: TOKEN }))],
  ["GET /api/bookings/ics/[token]", () => icsGET(new Request(`${BASE}/api/bookings/ics/${TOKEN}`), params({ token: TOKEN }))],
];

beforeEach(() => {
  session.value = null;
});

describe(`booking, posture: booking ${ON ? "ON" : "OFF"}`, () => {
  it("every booking route and page sits under the capability's registered prefixes", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
    const served = [...files("app/api/bookings"), ...files("app/dashboard/bookings")]
      .filter((f) => /\/(route\.ts|page\.tsx)$/.test(f))
      .map((f) => "/" + relative("app", f).replace(/\/(route\.ts|page\.tsx)$/, ""));
    expect(served.length).toBe(7);
    for (const path of served) {
      expect(CAPABILITY_ROUTES.booking.some((p) => path === p || path.startsWith(`${p}/`)), path).toBe(true);
      expect(isPathDisabledByCapability(path), path).toBe(!ON);
    }
  });

  it(ON ? "its settings are visible" : "its settings are hidden", () => {
    const keys = ALL_DEFINITIONS.filter((d) => d.requiresFlag === "booking").map((d) => d.key);
    expect(keys.length).toBe(10);
    const visible = new Set(visibleDefinitions(false).map((d) => d.key));
    for (const k of keys) expect(visible.has(k), k).toBe(ON);
  });

  if (!ON) {
    it.each([...OWNER_CALLS, ...LINK_CALLS])("%s answers 404 signed in, before anything else runs", async (_name, call) => {
      session.value = OWNER;
      const res = await call();
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Not found." });
    });

    it("the Bookings page is not found", async () => {
      session.value = OWNER;
      await expect(BookingsPage()).rejects.toThrow("NEXT_NOT_FOUND");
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
      const res = await clientGET(new Request(`${BASE}/api/bookings/c/not-a-token`), params({ token: "not-a-token" }));
      expect(res.status).toBe(404);
      expect(await res.text()).toMatch(/not valid/);
      const ics = await icsGET(new Request(`${BASE}/api/bookings/ics/not-a-token`), params({ token: "not-a-token" }));
      expect(ics.status).toBe(404);
    });

    it.each([
      ["client", () => clientPOST(new Request(`${BASE}/api/bookings/c/${TOKEN}`, { method: "POST", headers: { origin: "https://evil.example" }, body: form() }), params({ token: TOKEN }))],
      ["open page", () => publicPOST(new Request(`${BASE}/api/bookings/p/${TOKEN}`, { method: "POST", headers: { origin: "https://evil.example" }, body: form() }), params({ token: TOKEN }))],
    ])("a %s form from another website is refused", async (_name, call) => {
      const res = await call();
      expect(res.status).toBe(403);
    });
  }
});

describe("booking is built only with its refund call installed", () => {
  // The call and its row in the gate-locked permission list land together, in one CEO-run
  // step (rule 22), as client payments' did; until then booking is not built, so no switch
  // for it is offered (config/capabilities.ts).
  it("builtCapabilities.booking is true exactly when lib/booking/stripe-calls.ts holds the real call", () => {
    const stub = readFileSync("lib/booking/stripe-calls.ts", "utf8").includes("NOT INSTALLED YET");
    // The matrix's ON leg marks the capability built in its throwaway checkout
    // (scripts/set-flag.mjs), so the rule is read in the committed posture only.
    if (ON) expect(builtCapabilities.booking).toBe(true);
    else expect(builtCapabilities.booking).toBe(!stub);
  });
});
