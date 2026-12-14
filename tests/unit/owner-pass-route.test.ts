// @vitest-environment node
// GET /api/auth/owner-pass (app-business-core issue 1477): the door the factory
// dashboard sends the owner's browser to. Both states: in the live app (and a
// preview with no owner) it answers 404 before reading anything; on a preview it
// hands the pass to the "owner-pass" sign-in, behind the route limit, and says
// plainly when the pass is refused. The pass's own rules are tested in
// owner-pass.test.ts and the sign-in itself in owner-pass-signin.test.ts.

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MfaSignInError } from "@/lib/mfa/sign-in";

// next-auth's own module does not load under the unit runner; the route only
// needs its error class to tell a refused sign-in from the success redirect.
const { AuthError } = vi.hoisted(() => ({ AuthError: class AuthError extends Error {} }));
vi.mock("next-auth", () => ({ AuthError }));

const m = vi.hoisted(() => ({
  signIn: vi.fn(),
  guard: vi.fn(),
  record: vi.fn(),
  device: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ signIn: m.signIn }));
vi.mock("@/lib/abuse/route-limit", () => ({
  guardRouteAction: m.guard,
  recordBehaviour: m.record,
  ROUTE_LIMIT_MESSAGE: "Too many requests.",
}));
vi.mock("@/lib/session/context", () => ({ ensureDeviceCookie: m.device }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { GET } from "@/app/api/auth/owner-pass/route";

const URL_ = "https://demo-preview-piers-gibbard-s-projects.vercel.app/api/auth/owner-pass?pass=ao1.a.b";
const get = () => GET(new NextRequest(URL_));

beforeEach(() => {
  vi.resetAllMocks();
  m.guard.mockResolvedValue(null);
  process.env.VERCEL_ENV = "preview";
  process.env.OWNER_EMAIL = "owner@example.com";
});
afterEach(() => {
  delete process.env.VERCEL_ENV;
  delete process.env.OWNER_EMAIL;
});

describe("off: the live app and a preview with no owner", () => {
  for (const [name, env] of [
    ["the live app", { VERCEL_ENV: "production" }],
    ["a local server", { VERCEL_ENV: undefined }],
    ["a preview with no owner account", { OWNER_EMAIL: undefined }],
  ] as const) {
    it(`answers 404 in ${name}, before any sign-in or limit`, async () => {
      for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      const res = await get();
      expect(res.status).toBe(404);
      expect(m.signIn).not.toHaveBeenCalled();
      expect(m.guard).not.toHaveBeenCalled();
    });
  }
});

describe("on: a preview with an owner account", () => {
  it("hands the pass to the owner-pass sign-in, bound for the app's dashboard", async () => {
    const res = await get();
    expect(m.device).toHaveBeenCalled();
    expect(m.signIn).toHaveBeenCalledWith("owner-pass", { pass: "ao1.a.b", redirectTo: "/dashboard" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://demo-preview-piers-gibbard-s-projects.vercel.app/dashboard");
  });

  it("passes an empty pass along when none is given (the sign-in refuses it)", async () => {
    await GET(new NextRequest("https://demo-preview-piers-gibbard-s-projects.vercel.app/api/auth/owner-pass"));
    expect(m.signIn).toHaveBeenCalledWith("owner-pass", { pass: "", redirectTo: "/dashboard" });
  });

  it("lets the sign-in's own redirect through", async () => {
    const redirect = new Error("NEXT_REDIRECT");
    m.signIn.mockRejectedValue(redirect);
    await expect(get()).rejects.toBe(redirect);
  });

  it("is limited like the sign-in form", async () => {
    m.guard.mockResolvedValue({ allowed: false });
    const res = await get();
    expect(res.status).toBe(429);
    expect(m.guard).toHaveBeenCalledWith("auth.signin");
    expect(m.signIn).not.toHaveBeenCalled();
  });

  it("refuses a bad or used pass in plain words, and scores it as a refused sign-in", async () => {
    m.signIn.mockRejectedValue(new AuthError("CredentialsSignin"));
    const res = await get();
    expect(res.status).toBe(401);
    expect(await res.text()).toMatch(/ended or was already used/);
    expect(m.record).toHaveBeenCalledWith(expect.anything(), "auth_refused");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("never lets a pass stand in for the owner's second factor", async () => {
    m.signIn.mockRejectedValue(new AuthError("CallbackRouteError", { cause: new MfaSignInError("mfa_code_required") }));
    const res = await get();
    expect(res.status).toBe(401);
    expect(await res.text()).toMatch(/Two-step sign-in is on/);
    expect(m.record).not.toHaveBeenCalled();
  });
});
