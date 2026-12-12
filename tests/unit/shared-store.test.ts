// The app's one shared-store client (lib/shared-store.ts) and the data cache's
// use of it (lib/cache/backend.ts), against a fake Upstash REST endpoint that
// answers the way Upstash documents (upstash.com/docs/redis/features/restapi):
// the command as one JSON array in the POST body, `{"result": …}` on success,
// HTTP 400 with `{"error": …}` on a refused command, SET … NX answering null
// when the key is there.
// @vitest-environment node

import { describe, expect, it } from "vitest";
import { InMemoryCacheBackend, SharedStoreCacheBackend, createCacheBackend } from "@/lib/cache/backend";
import { createCache } from "@/lib/cache/cache";
import { RedisRestClient, sharedStoreSelection, type FetchLike } from "@/lib/shared-store";

/** A small Redis behind Upstash's REST form: strings with expiry, INCR, SCAN. */
function fakeUpstash(clock: { t: number }) {
  const data = new Map<string, { v: string; exp: number }>();
  const sent: string[][] = [];
  const live = (k: string) => {
    const e = data.get(k);
    if (e && e.exp <= clock.t) data.delete(k);
    return data.get(k)?.v ?? null;
  };
  const fetchImpl: FetchLike = async (url, init) => {
    expect(url).toBe("https://store.test");
    expect(init?.method).toBe("POST");
    expect(init?.headers?.Authorization).toBe("Bearer tok");
    const args = JSON.parse(init?.body ?? "null") as string[];
    sent.push(args);
    const [cmd, ...a] = args;
    const ok = (result: unknown) => ({ ok: true, status: 200, json: async () => ({ result }) });
    switch (cmd.toUpperCase()) {
      case "MGET":
        return ok(a.map(live));
      case "SET": {
        const [k, v, ...opts] = a;
        const nx = opts.includes("NX");
        const px = Number(opts[opts.indexOf("PX") + 1]);
        if (nx && live(k) !== null) return ok(null);
        data.set(k, { v, exp: clock.t + px });
        return ok("OK");
      }
      case "DEL":
        return ok(a.filter((k) => live(k) !== null && data.delete(k)).length);
      case "INCR": {
        const n = (Number(live(a[0])) || 0) + 1;
        data.set(a[0], { v: String(n), exp: data.get(a[0])?.exp ?? Infinity });
        return ok(n);
      }
      case "EXPIRE": {
        const e = data.get(a[0]);
        if (e) e.exp = clock.t + Number(a[1]) * 1000;
        return ok(e ? 1 : 0);
      }
      case "SCAN": {
        const prefix = a[2].replace(/\*$/, "").replace(/\\(.)/g, "$1");
        const keys = [...data.keys()].filter((k) => k.startsWith(prefix) && live(k) !== null);
        // two pages, as a real SCAN may answer
        return a[0] === "0" && keys.length > 1 ? ok(["7", keys.slice(0, 1)]) : ok(["0", a[0] === "0" ? keys : keys.slice(1)]);
      }
      default:
        return { ok: false, status: 400, json: async () => ({ error: `ERR unknown command '${cmd}'` }) };
    }
  };
  return { fetchImpl, sent, data };
}

describe("RedisRestClient — Upstash's POST-command-in-body form", () => {
  it("posts the command as one JSON array to the base URL with the bearer token", async () => {
    const seen: { url?: string; body?: string; type?: string } = {};
    const client = new RedisRestClient("https://store.test/", "tok", async (url, init) => {
      Object.assign(seen, { url, body: init?.body, type: init?.headers?.["Content-Type"] });
      return { ok: true, status: 200, json: async () => ({ result: "OK" }) };
    });
    expect(await client.command("SET", "k", '{"a":"b/c d"}', "PX", 5000, "NX")).toBe("OK");
    expect(seen.url).toBe("https://store.test");
    expect(seen.type).toBe("application/json");
    expect(JSON.parse(seen.body ?? "")).toEqual(["SET", "k", '{"a":"b/c d"}', "PX", "5000", "NX"]);
  });

  it("throws on a refused command, naming it", async () => {
    const client = new RedisRestClient("https://store.test", "tok", async () => ({ ok: false, status: 400, json: async () => ({ error: "ERR syntax error" }) }));
    await expect(client.command("SET", "k")).rejects.toThrow(/\(400\) for "SET"/);
  });

  it("throws on an error answer even with status 200", async () => {
    const client = new RedisRestClient("https://store.test", "tok", async () => ({ ok: true, status: 200, json: async () => ({ error: "WRONGPASS invalid password" }) }));
    await expect(client.command("GET", "k")).rejects.toThrow(/WRONGPASS/);
  });
});

describe("one selection rule for every store user", () => {
  it("the data cache picks the shared store exactly when the rate limiter does", () => {
    const env = { RATE_LIMIT_STORE_URL: "https://store.test", RATE_LIMIT_STORE_TOKEN: "tok" };
    expect(sharedStoreSelection(env)).toEqual({ kind: "rest", url: "https://store.test", token: "tok" });
    expect(createCacheBackend(env)).toBeInstanceOf(SharedStoreCacheBackend);
    expect(createCacheBackend({ RATE_LIMIT_ALLOW_IN_MEMORY: "true" })).toBeInstanceOf(InMemoryCacheBackend);
  });

  it("refuses the in-memory stand-in on a deployed instance, and refuses no store at all", () => {
    expect(() => createCacheBackend({ RATE_LIMIT_ALLOW_IN_MEMORY: "true", VERCEL_ENV: "preview" })).toThrow(/cannot be honoured on a deployed instance/);
    expect(() => createCacheBackend({})).toThrow(/not configured/);
    expect(() => createCacheBackend({ RATE_LIMIT_STORE_URL: "https://store.test" })).toThrow(/RATE_LIMIT_STORE_TOKEN is missing/);
  });
});

describe("the data cache over the REST store", () => {
  const POLICY = {
    "report-summary": {
      layer: "shared-store" as const,
      freshSeconds: 60,
      staleSeconds: 30,
      invalidation: "event" as const,
      clearedBy: ["report.changed"],
      personalData: false,
      reason: "A month's summary; every change clears it.",
    },
  };

  it("keeps, serves, clears, locks and forgets through the documented commands only", async () => {
    const clock = { t: Date.parse("2026-12-12T10:00:00Z") };
    const store = fakeUpstash(clock);
    const backend = new SharedStoreCacheBackend(new RedisRestClient("https://store.test", "tok", store.fetchImpl));
    const cache = createCache({ backend, policies: POLICY, now: () => clock.t, random: () => 0.5, env: { LOG_SINK: "console" } as never });
    let n = 0;
    const load = async () => ({ n: ++n });
    expect(await cache.readThrough("acct-a", "report-summary", ["x"], load)).toEqual({ n: 1 });
    expect(await cache.readThrough("acct-a", "report-summary", ["x"], load)).toEqual({ n: 1 });
    await cache.clearCacheOn("acct-a", "report.changed");
    expect(await cache.readThrough("acct-a", "report-summary", ["x"], load)).toEqual({ n: 2 });
    expect(new Set(store.sent.map((a) => a[0]))).toEqual(new Set(["MGET", "SET", "DEL", "INCR", "EXPIRE"]));
    // the lock is SET … PX … NX; the entry is SET … PX with its whole lifetime (fresh + stale)
    expect(store.sent.find((a) => a[0] === "SET" && a.includes("NX"))).toBeDefined();
    expect(store.sent.find((a) => a[0] === "SET" && !a.includes("NX"))).toEqual(expect.arrayContaining(["PX", "90000"]));
    expect(await cache.forgetTenantCache("acct-a")).toBe(2);
    expect([...store.data.keys()].filter((k) => k.startsWith("tenant:acct-a:"))).toEqual([]);
  });

  it("refuses an answer from the store in a shape it does not know", async () => {
    const backend = new SharedStoreCacheBackend({ command: async () => "not a list" });
    await expect(backend.mget(["a", "b"])).rejects.toThrow(/unexpected shape/);
    await expect(backend.keysWithPrefix("p")).rejects.toThrow(/unexpected shape/);
  });
});
