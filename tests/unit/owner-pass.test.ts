// @vitest-environment node
// The owner's one-tap sign-in to a test version (app-business-core issue 1477):
// where it exists, which passes it accepts, and that a pass is spent once.

import { describe, expect, it } from "vitest";
import {
  FACTORY_PASS_PUBLIC_KEY,
  OWNER_PASS_PATH,
  PASS_MAX_S,
  checkOwnerPass,
  ownerEmail,
  ownerPassOn,
  requestHost,
  spendOwnerPass,
  type CheckedPass,
  type SpendStore,
} from "@/lib/owner-pass";

const HOST = "demo-preview-piers-gibbard-s-projects.vercel.app";
const EMAIL = "owner@example.com";
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const b64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString("base64url");

async function keyPair() {
  const k = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", k.publicKey);
  return { privateKey: k.privateKey, publicKey: String(jwk.x) };
}

async function makePass(
  privateKey: CryptoKey,
  over: Record<string, unknown> = {},
  prefix = "ao1",
): Promise<string> {
  const claims = {
    v: 1,
    scope: "app-owner",
    sub: EMAIL,
    host: HOST,
    iat: NOW,
    exp: NOW + 120_000,
    jti: "abcdefghijklmnop1234",
    ...over,
  };
  const payload = b64(new TextEncoder().encode(JSON.stringify(claims)));
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new TextEncoder().encode(`${prefix}.${payload}`));
  return `${prefix}.${payload}.${b64(sig)}`;
}

const want = { email: EMAIL, host: HOST, now: NOW };

describe("the owner pass exists only in test versions", () => {
  it("is on for a preview deployment with an owner account", () => {
    expect(ownerPassOn({ VERCEL_ENV: "preview", OWNER_EMAIL: EMAIL })).toBe(true);
  });

  it("is off in the live app, and anywhere not deployed as a preview", () => {
    expect(ownerPassOn({ VERCEL_ENV: "production", OWNER_EMAIL: EMAIL })).toBe(false);
    expect(ownerPassOn({ VERCEL_ENV: "development", OWNER_EMAIL: EMAIL })).toBe(false);
    expect(ownerPassOn({ OWNER_EMAIL: EMAIL })).toBe(false);
  });

  it("is off on a preview with no owner account", () => {
    expect(ownerPassOn({ VERCEL_ENV: "preview" })).toBe(false);
    expect(ownerPassOn({ VERCEL_ENV: "preview", OWNER_EMAIL: "  " })).toBe(false);
  });

  it("reads the owner address and the request's address plainly", () => {
    expect(ownerEmail({ OWNER_EMAIL: " Owner@Example.com " })).toBe(EMAIL);
    expect(requestHost("Demo.example.com:443")).toBe("demo.example.com");
    expect(requestHost(null)).toBe("");
    expect(OWNER_PASS_PATH).toBe("/api/auth/owner-pass");
  });

  it("carries the factory dashboard's public pass key, which can only check a pass", () => {
    expect(Buffer.from(FACTORY_PASS_PUBLIC_KEY, "base64url")).toHaveLength(32);
  });
});

describe("a pass is accepted only when everything matches", () => {
  it("accepts the dashboard's pass for this owner and this address", async () => {
    const { privateKey, publicKey } = await keyPair();
    const got = await checkOwnerPass(publicKey, await makePass(privateKey), want);
    expect(got).toEqual({ email: EMAIL, jti: "abcdefghijklmnop1234", exp: NOW + 120_000 });
  });

  it("matches the owner and the address whatever their case", async () => {
    const { privateKey, publicKey } = await keyPair();
    const pass = await makePass(privateKey, { sub: "OWNER@example.com", host: HOST.toUpperCase() });
    expect(await checkOwnerPass(publicKey, pass, want)).not.toBeNull();
  });

  it("refuses a pass signed with any other key", async () => {
    const a = await keyPair();
    const b = await keyPair();
    expect(await checkOwnerPass(b.publicKey, await makePass(a.privateKey), want)).toBeNull();
    expect(await checkOwnerPass(FACTORY_PASS_PUBLIC_KEY, await makePass(a.privateKey), want)).toBeNull();
  });

  it("refuses a changed payload", async () => {
    const { privateKey, publicKey } = await keyPair();
    const [p, , s] = (await makePass(privateKey)).split(".");
    const other = b64(new TextEncoder().encode(JSON.stringify({ v: 1, scope: "app-owner", sub: "x@y.z" })));
    expect(await checkOwnerPass(publicKey, `${p}.${other}.${s}`, want)).toBeNull();
  });

  it("refuses the dashboard's own look-only pass, and any other prefix or scope", async () => {
    const { privateKey, publicKey } = await keyPair();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, { scope: "look-only" }, "pp1"), want)).toBeNull();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, {}, "pp1"), want)).toBeNull();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, { scope: "look-only" }), want)).toBeNull();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, { v: 2 }), want)).toBeNull();
  });

  it("refuses another owner or another address", async () => {
    const { privateKey, publicKey } = await keyPair();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, { sub: "someone@example.com" }), want)).toBeNull();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, { sub: 7 }), want)).toBeNull();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, { host: "other-preview.vercel.app" }), want)).toBeNull();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, { host: null }), want)).toBeNull();
  });

  it("refuses when the app has no owner or the address is unknown", async () => {
    const { privateKey, publicKey } = await keyPair();
    const pass = await makePass(privateKey);
    expect(await checkOwnerPass(publicKey, pass, { ...want, email: "" })).toBeNull();
    expect(await checkOwnerPass(publicKey, pass, { ...want, host: "" })).toBeNull();
  });

  it("refuses an expired pass, one from the future, and one that claims too long a life", async () => {
    const { privateKey, publicKey } = await keyPair();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey), { ...want, now: NOW + 120_000 })).toBeNull();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, { iat: NOW + 120_000, exp: NOW + 180_000 }), want)).toBeNull();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, { exp: NOW + PASS_MAX_S * 1000 + 1 }), want)).toBeNull();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, { iat: "soon" }), want)).toBeNull();
  });

  it("refuses a pass with no proper one-use id", async () => {
    const { privateKey, publicKey } = await keyPair();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, { jti: "short" }), want)).toBeNull();
    expect(await checkOwnerPass(publicKey, await makePass(privateKey, { jti: 12345678901234567 }), want)).toBeNull();
  });

  it("refuses anything that is not a pass", async () => {
    const { publicKey } = await keyPair();
    for (const bad of [undefined, 5, "", "ao1.x", "ao1.a.b.c", "ao1.***.***", "x".repeat(3000), "ao1..AAAA"]) {
      expect(await checkOwnerPass(publicKey, bad, want)).toBeNull();
    }
    const { privateKey } = await keyPair();
    expect(await checkOwnerPass("", await makePass(privateKey), want)).toBeNull();
    expect(await checkOwnerPass("AAAA", await makePass(privateKey), want)).toBeNull();
    const notJson = b64(new TextEncoder().encode("not json"));
    const sig = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new TextEncoder().encode(`ao1.${notJson}`));
    const { publicKey: pk2 } = await keyPair();
    expect(await checkOwnerPass(pk2, `ao1.${notJson}.${b64(sig)}`, want)).toBeNull();
  });

  it("refuses a signed payload that is not an object", async () => {
    const { privateKey, publicKey } = await keyPair();
    const payload = b64(new TextEncoder().encode("null"));
    const sig = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new TextEncoder().encode(`ao1.${payload}`));
    expect(await checkOwnerPass(publicKey, `ao1.${payload}.${b64(sig)}`, want)).toBeNull();
    const text = b64(new TextEncoder().encode("\"text\""));
    const sig2 = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new TextEncoder().encode(`ao1.${text}`));
    expect(await checkOwnerPass(publicKey, `ao1.${text}.${b64(sig2)}`, want)).toBeNull();
  });

  it("uses the real clock when none is given", async () => {
    const { privateKey, publicKey } = await keyPair();
    const now = Date.now();
    const pass = await makePass(privateKey, { iat: now, exp: now + 60_000 });
    expect(await checkOwnerPass(publicKey, pass, { email: EMAIL, host: HOST })).not.toBeNull();
  });
});

class MemoryStore implements SpendStore {
  counts = new Map<string, number>();
  holds = new Map<string, number>();
  async add(key: string, amount: number): Promise<number> {
    const n = (this.counts.get(key) ?? 0) + amount;
    this.counts.set(key, n);
    return n;
  }
  async holdUntil(key: string, until: number): Promise<void> {
    this.holds.set(key, until);
  }
  async heldUntil(key: string): Promise<number> {
    return this.holds.get(key) ?? 0;
  }
}

describe("a pass is spent on first use", () => {
  const pass: CheckedPass = { email: EMAIL, jti: "abcdefghijklmnop1234", exp: NOW + 120_000 };

  it("opens once, then never again", async () => {
    const store = new MemoryStore();
    expect(await spendOwnerPass(store, pass, NOW)).toBe(true);
    expect(await spendOwnerPass(store, pass, NOW + 1000)).toBe(false);
  });

  it("is refused when counted before, even with no mark left", async () => {
    const store = new MemoryStore();
    store.counts.set("owner-pass:abcdefghijklmnop1234", 1);
    expect(await spendOwnerPass(store, pass, NOW)).toBe(false);
  });

  it("fails loudly when the store cannot be reached", async () => {
    const store = new MemoryStore();
    store.heldUntil = async () => {
      throw new Error("store down");
    };
    await expect(spendOwnerPass(store, pass, NOW)).rejects.toThrow("store down");
  });

  it("uses the real clock when none is given", async () => {
    expect(await spendOwnerPass(new MemoryStore(), { ...pass, exp: Date.now() + 60_000 })).toBe(true);
  });
});
