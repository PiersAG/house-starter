// The data cache (lib/cache/cache.ts; app-business-core #737 and #738). Each test
// names the requirement it proves (Matt Murphy row ids from the tickets).
// @vitest-environment node

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@libsql/client";
import type { CachePolicy } from "@/config/cache-policy";
import { MissingTenantKeyError } from "@/lib/cache-key";
import { InMemoryCacheBackend, type CacheBackend } from "@/lib/cache/backend";
import { CacheRefusedError, SHARED_TENANCY_ID, STATS_EVERY, createCache, hitRate, partsDigest } from "@/lib/cache/cache";
import { registerLogSink, type LogRecord } from "@/lib/observability/log";

const POLICIES: Record<string, CachePolicy> = {
  "report-summary": {
    layer: "shared-store",
    freshSeconds: 60,
    staleSeconds: 30,
    invalidation: "event",
    clearedBy: ["report.changed"],
    personalData: false,
    reason: "A summary of last month's work; a minute behind is fine and every change clears it.",
  },
  "team-names": {
    layer: "shared-store",
    freshSeconds: 300,
    staleSeconds: 0,
    invalidation: "event",
    clearedBy: ["team.changed", "report.changed"],
    personalData: false,
    reason: "Team display names change rarely and every rename clears them.",
  },
  "public-help": {
    layer: "cdn",
    freshSeconds: 3600,
    staleSeconds: 0,
    invalidation: "time",
    clearedBy: [],
    personalData: false,
    reason: "Public help text, the same for everyone.",
  },
};

// Log records land here (a sink of the test's own; the default sink writes to a database).
const logged: LogRecord[] = [];
registerLogSink({ name: "cache-test", send: async (r: LogRecord) => void logged.push(r) } as never);
const ENV = { LOG_SINK: "cache-test", LOG_LEVEL: "debug" } as unknown as NodeJS.ProcessEnv;
const settle = () => new Promise<void>((r) => setImmediate(r));
const yieldOnce = () => new Promise<void>((r) => setImmediate(r));

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function setup(over: { backend?: CacheBackend; clock?: { t: number }; random?: () => number } = {}) {
  const clock = over.clock ?? { t: Date.parse("2026-12-12T10:00:00Z") };
  const backend = over.backend ?? new InMemoryCacheBackend(() => clock.t);
  const cache = createCache({ backend, policies: POLICIES, now: () => clock.t, random: over.random ?? (() => 0.5), sleep: yieldOnce, env: ENV });
  return { cache, backend, clock };
}

afterEach(() => {
  vi.restoreAllMocks();
  logged.length = 0;
});

describe("what may be cached (R0858, R0859, R0949)", () => {
  it("refuses prices, permissions, inventory and account status, and names that look like them", async () => {
    const { cache } = setup();
    for (const type of ["pricing", "permissions", "inventory", "account-status", "product-prices", "user-roles", "stock-levels", "plan-limits"]) {
      await expect(cache.readThrough("t1", type, [], async () => 1)).rejects.toBeInstanceOf(CacheRefusedError);
    }
  });

  it("refuses a data type with no policy: nothing is cached until someone says how stale it may be", async () => {
    const { cache } = setup();
    await expect(cache.readThrough("t1", "orders", [], async () => 1)).rejects.toThrow(/no entry in the cache policy/);
  });

  it("refuses a policy set that breaks a rule, at the cache's start", () => {
    const bad = { "user-data": { ...POLICIES["report-summary"], invalidation: "time" as const, clearedBy: [] } };
    expect(() => createCache({ backend: new InMemoryCacheBackend(), policies: bad, env: ENV })).toThrow(/cleared by event/);
  });
});

describe("one layer per data type (R0946, R0950, R1005)", () => {
  it("a CDN type is not read through the data cache, so no type lives in two layers", async () => {
    const { cache } = setup();
    await expect(cache.readThrough("t1", "public-help", [], async () => 1)).rejects.toThrow(/kept on the cdn/);
  });
});

describe("every key carries the account (#737, Matt #113)", () => {
  it("two accounts with the same lookup each get their own answer, never the other's", async () => {
    const { cache } = setup();
    expect(await cache.readThrough("acct-a", "report-summary", ["2026-11"], async () => ({ owner: "a" }))).toEqual({ owner: "a" });
    expect(await cache.readThrough("acct-b", "report-summary", ["2026-11"], async () => ({ owner: "b" }))).toEqual({ owner: "b" });
    expect(await cache.readThrough("acct-a", "report-summary", ["2026-11"], async () => ({ owner: "wrong" }))).toEqual({ owner: "a" });
    expect(await cache.readThrough("acct-b", "report-summary", ["2026-11"], async () => ({ owner: "wrong" }))).toEqual({ owner: "b" });
  });

  it("a lookup with no account throws before the store is touched", async () => {
    const { cache } = setup();
    const load = vi.fn(async () => 1);
    await expect(cache.readThrough("", "report-summary", [], load)).rejects.toBeInstanceOf(MissingTenantKeyError);
    await expect(cache.readThrough(null as unknown as string, "report-summary", [], load)).rejects.toBeInstanceOf(MissingTenantKeyError);
    expect(load).not.toHaveBeenCalled();
  });

  it("refuses shared tenancy's common id, which does not tell accounts apart", async () => {
    // read from the source: importing lib/tenant-context.ts would load sign-in
    const source = readFileSync(join(__dirname, "..", "..", "lib/tenant-context.ts"), "utf8");
    const SHARED_TENANT_ID = /export const SHARED_TENANT_ID = "([^"]+)"/.exec(source)?.[1];
    expect(SHARED_TENANCY_ID).toBe(SHARED_TENANT_ID);
    if (!SHARED_TENANT_ID) return;
    const { cache } = setup();
    await expect(cache.readThrough(SHARED_TENANT_ID, "report-summary", [], async () => 1)).rejects.toThrow(/account's own id/);
    await expect(cache.clearCacheOn(SHARED_TENANT_ID, "report.changed")).rejects.toThrow(/account's own id/);
  });

  it("keys hold a hash of the lookup, never the lookup itself (R1088)", async () => {
    const { cache, backend } = setup();
    await cache.readThrough("acct-a", "report-summary", ["jane@example.com"], async () => 1);
    const keys = await backend.keysWithPrefix("tenant:acct-a:");
    expect(keys.join(" ")).not.toContain("jane");
    expect(keys).toContain(`tenant:acct-a:datacache:e:report-summary:${partsDigest(["jane@example.com"])}`);
  });
});

describe("served from the cache while fresh, measured (R0945, R0947, R1086, R1222)", () => {
  it("a thousand reads in its lifetime cost one database load; hit rate and loads say so", async () => {
    const { cache } = setup();
    const load = vi.fn(async () => ({ total: 42 }));
    for (let i = 0; i < 1000; i += 1) await cache.readThrough("acct-a", "report-summary", ["m"], load);
    expect(load).toHaveBeenCalledTimes(1);
    const s = cache.stats();
    expect(s.loads).toBe(1);
    expect(s.lookups).toBe(1000);
    expect(hitRate(s)).toBeGreaterThanOrEqual(0.95);
  });

  it("after its lifetime the next read loads again", async () => {
    const { cache, clock } = setup();
    const load = vi.fn(async () => 1);
    await cache.readThrough("acct-a", "team-names", [], load);
    clock.t += 301_000;
    await cache.readThrough("acct-a", "team-names", [], load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("a miss and a hit give the same shape (the answer is plain JSON)", async () => {
    const { cache } = setup();
    const first = await cache.readThrough("acct-a", "report-summary", [], async () => ({ at: new Date("2026-12-01T00:00:00Z") }));
    const second = await cache.readThrough("acct-a", "report-summary", [], async () => ({ at: new Date(0) }));
    expect(first).toEqual(second);
    expect(first).toEqual({ at: "2026-12-01T00:00:00.000Z" });
  });

  it("logs a summary with the hit rate and load count", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { cache } = setup();
    for (let i = 0; i < STATS_EVERY; i += 1) await cache.readThrough("acct-a", "report-summary", [], async () => 1);
    await settle();
    const summary = logged.find((r) => r.event === "cache.stats");
    expect(summary?.fields).toMatchObject({ lookups: STATS_EVERY, loads: 1 });
    expect(Number(summary?.fields.hitRate)).toBeGreaterThan(0.99);
  });
});

describe("cleared by the write, at once (R0860, R1003, R0950)", () => {
  it("clearCacheOn makes the next read load the new data, with no time passing", async () => {
    const { cache } = setup();
    let total = 1;
    const load = async () => ({ total });
    expect(await cache.readThrough("acct-a", "report-summary", [], load)).toEqual({ total: 1 });
    total = 2;
    expect(await cache.readThrough("acct-a", "report-summary", [], load)).toEqual({ total: 1 });
    expect(await cache.clearCacheOn("acct-a", "report.changed")).toEqual(["report-summary", "team-names"]);
    expect(await cache.readThrough("acct-a", "report-summary", [], load)).toEqual({ total: 2 });
  });

  it("clears only that account", async () => {
    const { cache } = setup();
    const load = vi.fn(async () => 1);
    await cache.readThrough("acct-a", "report-summary", [], load);
    await cache.readThrough("acct-b", "report-summary", [], load);
    await cache.clearCacheOn("acct-a", "report.changed");
    await cache.readThrough("acct-b", "report-summary", [], load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("a load that started before the write is not served after it", async () => {
    const { cache } = setup();
    const gate = deferred<void>();
    const slow = cache.readThrough("acct-a", "report-summary", [], async () => {
      await gate.promise;
      return { total: "old" };
    });
    await yieldOnce();
    await cache.clearCacheOn("acct-a", "report.changed");
    gate.resolve();
    expect(await slow).toEqual({ total: "old" });
    expect(await cache.readThrough("acct-a", "report-summary", [], async () => ({ total: "new" }))).toEqual({ total: "new" });
  });

  it("an event no policy names is refused, so a misspelt event cannot clear nothing quietly", async () => {
    const { cache } = setup();
    await expect(cache.clearCacheOn("acct-a", "report.chnaged")).rejects.toThrow(/no cache policy is cleared/);
  });
});

describe("stampede protection (R0861, R0951, R1004)", () => {
  it("a thousand requests in one instance at a cold key make one load (request coalescing)", async () => {
    const { cache } = setup();
    const gate = deferred<void>();
    const load = vi.fn(async () => {
      await gate.promise;
      return 7;
    });
    const all = Array.from({ length: 1000 }, () => cache.readThrough("acct-a", "report-summary", [], load));
    gate.resolve();
    expect(new Set(await Promise.all(all))).toEqual(new Set([7]));
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.stats().coalesced).toBe(999);
  });

  it("across instances, one holds the lock and loads; the others wait for its answer", async () => {
    const clock = { t: Date.parse("2026-12-12T10:00:00Z") };
    const backend = new InMemoryCacheBackend(() => clock.t);
    const instances = Array.from({ length: 20 }, () => setup({ backend, clock }).cache);
    const gate = deferred<void>();
    const load = vi.fn(async () => {
      await gate.promise;
      return "fresh";
    });
    const first = instances[0].readThrough("acct-a", "report-summary", [], load);
    await yieldOnce();
    await yieldOnce();
    const others = instances.slice(1).map((c) => c.readThrough("acct-a", "report-summary", [], load));
    for (let i = 0; i < 5; i += 1) await yieldOnce();
    gate.resolve();
    expect(await first).toBe("fresh");
    expect(await Promise.all(others)).toEqual(Array(19).fill("fresh"));
    expect(load).toHaveBeenCalledTimes(1);
    expect(instances.slice(1).reduce((n, c) => n + c.stats().waitedForOtherLoad, 0)).toBe(19);
  });

  it("when an entry goes stale, one request reloads and the rest get the previous answer (stale-while-revalidate)", async () => {
    const clock = { t: Date.parse("2026-12-12T10:00:00Z") };
    const backend = new InMemoryCacheBackend(() => clock.t);
    const instances = Array.from({ length: 10 }, () => setup({ backend, clock }).cache);
    await instances[0].readThrough("acct-a", "report-summary", [], async () => "v1");
    clock.t += 61_000; // past fresh (60 s), inside stale (30 s more)
    const gate = deferred<void>();
    const load = vi.fn(async () => {
      await gate.promise;
      return "v2";
    });
    const reloading = instances[1].readThrough("acct-a", "report-summary", [], load);
    await yieldOnce();
    await yieldOnce();
    const rest = await Promise.all(instances.slice(2).map((c) => c.readThrough("acct-a", "report-summary", [], load)));
    expect(rest).toEqual(Array(8).fill("v1"));
    gate.resolve();
    expect(await reloading).toBe("v2");
    expect(load).toHaveBeenCalledTimes(1);
    expect(await instances[9].readThrough("acct-a", "report-summary", [], load)).toBe("v2");
  });

  it("a wait is bounded: past the wait limit the request loads for itself", async () => {
    const clock = { t: Date.parse("2026-12-12T10:00:00Z") };
    const backend = new InMemoryCacheBackend(() => clock.t);
    await backend.set(`tenant:acct-a:datacache:l:report-summary:${partsDigest([])}`, "someone", 60_000, true);
    const cache = createCache({ backend, policies: POLICIES, now: () => clock.t, sleep: async () => void (clock.t += 500), waitMs: 3_000, env: ENV });
    expect(await cache.readThrough("acct-a", "report-summary", [], async () => "mine")).toBe("mine");
    expect(cache.stats().lockTimeouts).toBe(1);
  });

  it("lifetimes are spread by up to 10% so popular keys do not expire together", async () => {
    for (const [r, alive] of [[0, false], [1, true]] as const) {
      const { cache, clock } = setup({ random: () => r });
      const load = vi.fn(async () => 1);
      await cache.readThrough("acct-a", "team-names", [], load);
      clock.t += 300_000; // the nominal lifetime: 270 s at the low end, 330 s at the high end
      await cache.readThrough("acct-a", "team-names", [], load);
      expect(load).toHaveBeenCalledTimes(alive ? 1 : 2);
    }
  });
});

describe("failures are loud and never wrong (rule 20)", () => {
  const broken: CacheBackend = {
    mget: async () => Promise.reject(new Error("store down")),
    set: async () => Promise.reject(new Error("store down")),
    del: async () => Promise.reject(new Error("store down")),
    incr: async () => Promise.reject(new Error("store down")),
    keysWithPrefix: async () => Promise.reject(new Error("store down")),
  };

  it("a read with the store down answers from the database and logs the failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { cache } = setup({ backend: broken });
    expect(await cache.readThrough("acct-a", "report-summary", [], async () => 5)).toBe(5);
    expect(cache.stats().storeErrors).toBeGreaterThan(0);
    await settle();
    expect(logged.some((r) => r.event === "cache.store_failed" && r.level === "error")).toBe(true);
  });

  it("a clear with the store down throws, rather than leave the change shown stale", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { cache } = setup({ backend: broken });
    await expect(cache.clearCacheOn("acct-a", "report.changed")).rejects.toThrow(/could not be cleared/);
  });

  it("a failed load is not cached and releases its lock", async () => {
    const { cache } = setup();
    await expect(cache.readThrough("acct-a", "report-summary", [], async () => Promise.reject(new Error("db down")))).rejects.toThrow("db down");
    expect(await cache.readThrough("acct-a", "report-summary", [], async () => "ok")).toBe("ok");
  });

  it("an answer too large to keep is returned but not stored", async () => {
    const clock = { t: Date.parse("2026-12-12T10:00:00Z") };
    const cache = createCache({ backend: new InMemoryCacheBackend(() => clock.t), policies: POLICIES, now: () => clock.t, maxBytes: 200, env: ENV });
    const load = vi.fn(async () => "x".repeat(500));
    await cache.readThrough("acct-a", "report-summary", [], load);
    await cache.readThrough("acct-a", "report-summary", [], load);
    expect(load).toHaveBeenCalledTimes(2);
    expect(cache.stats().tooLarge).toBe(2);
  });
});

describe("account erasure (#737: cached personal data is cleared)", () => {
  it("forgetTenantCache removes every entry of that account and none of another's", async () => {
    const { cache, backend } = setup();
    await cache.readThrough("acct-a", "report-summary", ["1"], async () => 1);
    await cache.readThrough("acct-a", "team-names", [], async () => 1);
    await cache.clearCacheOn("acct-a", "team.changed");
    await cache.readThrough("acct-b", "report-summary", ["1"], async () => 1);
    expect(await cache.forgetTenantCache("acct-a")).toBe(3);
    expect(await backend.keysWithPrefix("tenant:acct-a:")).toEqual([]);
    expect(await backend.keysWithPrefix("tenant:acct-b:")).toHaveLength(1);
  });
});

describe("the database load drops (R0947, R1222: 'even caching for 60 seconds cuts your database calls by 95%')", () => {
  it("counted on a real database: 1,000 reads of an 8-way summary make 1 query with the cache, 1,000 without", async () => {
    const db = createClient({ url: ":memory:" });
    await db.execute("CREATE TABLE jobs (id INTEGER, team TEXT, hours REAL)");
    await db.execute("INSERT INTO jobs VALUES (1, 'a', 2.5), (2, 'a', 1), (3, 'b', 4)");
    let queries = 0;
    const summary = async () => {
      queries += 1;
      const r = await db.execute("SELECT team, SUM(hours) AS hours FROM jobs GROUP BY team ORDER BY team");
      return r.rows.map((row) => ({ team: String(row.team), hours: Number(row.hours) }));
    };
    for (let i = 0; i < 1000; i += 1) await summary();
    expect(queries).toBe(1000);

    queries = 0;
    const { cache } = setup();
    for (let i = 0; i < 1000; i += 1) await cache.readThrough("acct-a", "report-summary", [], summary);
    expect(queries).toBe(1);
    await db.execute("INSERT INTO jobs VALUES (4, 'b', 1)");
    await cache.clearCacheOn("acct-a", "report.changed");
    expect(await cache.readThrough("acct-a", "report-summary", [], summary)).toEqual([
      { team: "a", hours: 3.5 },
      { team: "b", hours: 5 },
    ]);
    expect(queries).toBe(2);
  });
});
