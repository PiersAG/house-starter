// @vitest-environment node
// The owner's one-tap sign-in to a test version (app-business-core issue 1477),
// through the REAL "owner-pass" authorize() in lib/auth.ts against a real
// catalog. Only the NextAuth wrapper is replaced, to hand the test the
// authorize() lib/auth.ts defines, and the factory's public pass key is swapped
// for a test key the test can sign with (the real signing half lives only in the
// live factory dashboard). Both states: on a preview it signs the seeded owner
// in, once per pass; in the live app it refuses before reading anything.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Provider = { id?: string; authorize: (c: unknown, r?: unknown) => Promise<unknown> };
const captured = vi.hoisted(() => ({ config: null as null | { providers: Provider[] }, key: "" }));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: (name: string) => (name.toLowerCase() === "x-forwarded-for" ? "203.0.113.17" : null) }),
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (options: unknown) => options }));
vi.mock("next-auth", () => ({
  default: (config: typeof captured.config) => {
    captured.config = config;
    return { handlers: {}, signIn: vi.fn(), signOut: vi.fn(), auth: vi.fn() };
  },
}));
// The shared store rightly refuses its in-memory stand-in on a deployed (here:
// preview) instance, so the test hands the sign-in the stand-in directly; the
// store's own selection rules are tested in the rate-limit tests.
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/rate-limit")>();
  let store = new real.InMemoryRateLimitStore();
  return {
    ...real,
    getRateLimiter: () => store,
    resetRateLimiterForTests: () => {
      store = new real.InMemoryRateLimitStore();
    },
  };
});
vi.mock("@/lib/owner-pass", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/owner-pass")>();
  // Read when lib/auth.ts is first imported (beforeAll, after the test key is made).
  return { ...real, FACTORY_PASS_PUBLIC_KEY: captured.key };
});

import { migrateCatalog } from "@/lib/migrate";
import { __resetCatalogCacheForTests, getCatalogDb } from "@/lib/catalog";
import { __resetDbCacheForTests } from "@/lib/db";
import { seedOwnerAccount } from "@/lib/owner-seed";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { createUser } from "@/lib/users";

const OWNER = "owner-1477@example.com";
const HOST = "demo-preview-piers-gibbard-s-projects.vercel.app";
const ENV_KEYS = [
  "CATALOG_DATABASE_URL",
  "TENANCY_MODE",
  "TENANT_PROVISIONER",
  "TENANT_DB_DIR",
  "RATE_LIMIT_ALLOW_IN_MEMORY",
  "AUTH_SECRET",
  "OWNER_EMAIL",
  "VERCEL_ENV",
];
const b64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString("base64url");
let workDir: string;
let signer: CryptoKey;
let n = 0;

async function pass(over: Record<string, unknown> = {}): Promise<string> {
  const now = Date.now();
  const claims = { v: 1, scope: "app-owner", sub: OWNER, host: HOST, iat: now, exp: now + 120_000, jti: `jti-${++n}-abcdefghijklmnop`, ...over };
  const payload = b64(new TextEncoder().encode(JSON.stringify(claims)));
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, signer, new TextEncoder().encode(`ao1.${payload}`));
  return `ao1.${payload}.${b64(sig)}`;
}

const provider = (id: string) => captured.config!.providers.find((p) => p.id === id)!;
const request = (host = HOST) => ({ headers: new Headers({ host }) });
const ownerSignIn = (p: unknown, host = HOST) => provider("owner-pass").authorize({ pass: p }, request(host));

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), "house-starter-owner-pass-"));
  const catalogUrl = `file:${join(workDir, "catalog.db")}`;
  process.env.CATALOG_DATABASE_URL = catalogUrl;
  process.env.TENANCY_MODE = "per_tenant";
  process.env.TENANT_PROVISIONER = "file";
  process.env.TENANT_DB_DIR = join(workDir, "tenants");
  process.env.RATE_LIMIT_ALLOW_IN_MEMORY = "true";
  process.env.AUTH_SECRET = "test-only-session-secret-for-the-sign-in-path-0123456789";
  process.env.OWNER_EMAIL = OWNER;
  __resetCatalogCacheForTests();
  __resetDbCacheForTests();
  await migrateCatalog(catalogUrl);
  await seedOwnerAccount(getCatalogDb(), OWNER);
  const k = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  signer = k.privateKey;
  captured.key = String((await crypto.subtle.exportKey("jwk", k.publicKey)).x);
  await import("@/lib/auth");
});
afterAll(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  rmSync(workDir, { recursive: true, force: true });
});
beforeEach(() => {
  resetRateLimiterForTests();
  vi.spyOn(console, "error").mockImplementation(() => {});
  process.env.VERCEL_ENV = "preview";
});

describe("the owner pass sign-in (lib/auth.ts, provider owner-pass)", () => {
  it("sits after the password sign-in, which stays the first and only other way in", () => {
    expect(captured.config!.providers.map((p) => p.id)).toEqual([undefined, "owner-pass"]);
  });

  it("on a preview, signs the seeded owner in with the dashboard's pass and keeps them signed in", async () => {
    const user = (await ownerSignIn(await pass())) as { email: string; rememberMe: boolean; tenantId: string; role: string } | null;
    expect(user?.email).toBe(OWNER);
    expect(user?.rememberMe).toBe(true);
    expect(user?.role).toBe("owner");
    expect(user?.tenantId).toMatch(/^t[0-9a-f]{32}$/);
  });

  it("uses each pass once", async () => {
    const p = await pass();
    expect(await ownerSignIn(p)).not.toBeNull();
    expect(await ownerSignIn(p)).toBeNull();
  });

  it("in the live app, refuses even a good pass, so production's sign-in is only the password one", async () => {
    process.env.VERCEL_ENV = "production";
    expect(await ownerSignIn(await pass())).toBeNull();
    delete process.env.VERCEL_ENV;
    expect(await ownerSignIn(await pass())).toBeNull();
  });

  it("refuses a pass for another address, another person, or a forged one", async () => {
    expect(await ownerSignIn(await pass(), "other-preview.vercel.app")).toBeNull();
    expect(await ownerSignIn(await pass({ sub: "someone@example.com" }))).toBeNull();
    const [p, c] = (await pass()).split(".");
    expect(await ownerSignIn(`${p}.${c}.${"A".repeat(86)}`)).toBeNull();
    expect(await ownerSignIn(undefined)).toBeNull();
  });

  it("never signs in an account other than the app's owner, whatever the pass names", async () => {
    await createUser(getCatalogDb(), { email: "customer-1477@example.com", passwordHash: "!" });
    expect(await ownerSignIn(await pass({ sub: "customer-1477@example.com" }))).toBeNull();
  });

  it("refuses when the owner account is missing", async () => {
    process.env.OWNER_EMAIL = "nobody-1477@example.com";
    try {
      expect(await ownerSignIn(await pass({ sub: "nobody-1477@example.com" }))).toBeNull();
    } finally {
      process.env.OWNER_EMAIL = OWNER;
    }
  });

  it("does not open the password sign-in to the seeded owner (it still has no usable password)", async () => {
    const password = captured.config!.providers[0];
    expect(await password.authorize({ email: OWNER, password: "any-password-at-all-1" })).toBeNull();
  });
});
