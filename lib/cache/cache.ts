// The data cache (app-business-core #737 and #738; Matt Murphy #3, #113, #179,
// #204, #205, #222, #243, #277, #280, #326). The one way the app caches data:
//
//   const view = await readThrough(tenantId, "report-summary", [from, to], () => loadSummary(db, from, to));
//   …and in the write that changes it, once it has committed:
//   await clearCacheOn(tenantId, "report.changed");
//
// WHAT IT GUARANTEES
//   * Only data config/cache-policy.ts allows, for the time it allows. Never
//     prices, permissions, inventory, account status (CacheRefusedError).
//   * Every key starts with the account (tenantCacheKey, lib/cache-key.ts): an
//     entry cannot be served to another account, and a call with no account
//     throws.
//   * Event-driven clearing: clearCacheOn() moves the data type's generation on,
//     so every earlier entry of that account and type is ignored from that
//     moment, on every instance. An entry records the generation it was loaded
//     under, so a load that races a write is ignored too ("the moment the data
//     changes the cache clears immediately and automatically", Matt #179).
//   * Stampede protection (Matt #179, #205, #222): when an entry expires, ONE
//     request reloads it, holding a short lock in the store (SET NX PX); the
//     others are served the previous answer while it is within its policy's
//     staleSeconds (stale-while-revalidate), or wait for the new one. Requests in
//     the same instance share one load (request coalescing), and lifetimes are
//     spread by ±10% so popular keys do not all expire together.
//   * Measured (Matt #204): cacheStats() counts lookups, hits, stale answers and
//     database loads; the hit rate says whether it works, the load count whether
//     the database load dropped. A summary is logged every STATS_EVERY lookups
//     (event "cache.stats").
//   * A store failure is never hidden and never wrong: it is logged
//     ("cache.store_failed") and counted, and the answer comes from the database.
//     A clearCacheOn() that cannot reach the store throws, because a write the
//     cache did not hear about would otherwise be shown stale.
//
// It keeps no copy of any answer in the instance: the only layer is the shared
// store, so it is the only one that has to know when data changes (Matt #222).

import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { CACHE_POLICIES, NEVER_CACHED, NEVER_PATTERN, assertCachePolicies, type CachePolicy } from "@/config/cache-policy";
import { PERSONAL_DATA_MAP } from "@/config/personal-data";
import { tenantCacheKey } from "@/lib/cache-key";
import { createCacheBackend, type CacheBackend } from "@/lib/cache/backend";
import { logEvent } from "@/lib/observability/log";

/** Thrown for a data type the policy does not allow in the shared store. */
export class CacheRefusedError extends Error {
  constructor(type: string, why: string) {
    super(`Cache refused "${type}": ${why} (config/cache-policy.ts).`);
    this.name = "CacheRefusedError";
  }
}

export interface CacheStats {
  lookups: number;
  hits: number;
  staleHits: number;
  misses: number;
  /** Database loads made by the cache — the query count it is meant to cut. */
  loads: number;
  /** Lookups that shared a load already running in this instance. */
  coalesced: number;
  /** Lookups that waited for another instance's load and got its answer. */
  waitedForOtherLoad: number;
  /** Lookups that waited for another load past the wait limit and loaded themselves. */
  lockTimeouts: number;
  /** Answers too large to keep. */
  tooLarge: number;
  storeErrors: number;
  /** Generations moved on by clearCacheOn. */
  clears: number;
}

export interface CacheOptions {
  backend: CacheBackend;
  policies?: Readonly<Record<string, CachePolicy>>;
  now?: () => number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long a reload lock is held at most (ms). */
  lockMs?: number;
  /** How long a lookup waits for another instance's load (ms). */
  waitMs?: number;
  /** Largest answer kept, in bytes of JSON. */
  maxBytes?: number;
  env?: NodeJS.ProcessEnv;
}

interface Entry {
  g: number;
  v: unknown;
  fresh: number;
  stale: number;
}

export const STATS_EVERY = 500;
/**
 * lib/tenant-context.ts's SHARED_TENANT_ID: in shared tenancy every account has
 * it, so it does not tell one account from another and is refused as a cache
 * key. Pass the account's own id instead (tests/unit/cache.test.ts holds the two equal).
 */
export const SHARED_TENANCY_ID = "__shared__";
const NAMESPACE = "datacache";

function emptyStats(): CacheStats {
  return { lookups: 0, hits: 0, staleHits: 0, misses: 0, loads: 0, coalesced: 0, waitedForOtherLoad: 0, lockTimeouts: 0, tooLarge: 0, storeErrors: 0, clears: 0 };
}

/** The share of lookups answered without the database, 0..1. */
export function hitRate(s: CacheStats): number {
  return s.lookups === 0 ? 0 : (s.hits + s.staleHits) / s.lookups;
}

/** A short, fixed-length digest of a lookup's parts: the key never carries the parts themselves. */
export function partsDigest(parts: readonly (string | number | boolean | null)[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

export function createCache(opts: CacheOptions) {
  const backend = opts.backend;
  const policies = opts.policies ?? CACHE_POLICIES;
  // A policy that breaks a rule stops the cache at its first use, loudly.
  assertCachePolicies(policies, Object.keys(PERSONAL_DATA_MAP));
  const now = opts.now ?? (() => Date.now());
  const random = opts.random ?? Math.random;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const lockMs = opts.lockMs ?? 10_000;
  const waitMs = opts.waitMs ?? 3_000;
  const maxBytes = opts.maxBytes ?? 100_000;
  const env = opts.env ?? process.env;
  const inFlight = new Map<string, Promise<unknown>>();
  let stats = emptyStats();

  function policyFor(type: string): CachePolicy {
    if (type in NEVER_CACHED || NEVER_PATTERN.test(type)) throw new CacheRefusedError(type, "this kind of data is never cached");
    const p = Object.prototype.hasOwnProperty.call(policies, type) ? policies[type] : undefined;
    if (!p) throw new CacheRefusedError(type, "it has no entry in the cache policy");
    if (p.layer !== "shared-store") throw new CacheRefusedError(type, `it is kept on the ${p.layer}, not in the data cache`);
    return p;
  }

  const genKey = (tenantId: string, type: string) => tenantCacheKey(tenantId, NAMESPACE, "g", type);
  const genTtlSeconds = (p: CachePolicy) => 2 * (p.freshSeconds + p.staleSeconds) + 60;

  function storeFailed(what: string, err: unknown, tenantId: string, type: string): void {
    stats.storeErrors += 1;
    logEvent(
      { level: "error", event: "cache.store_failed", tenantId, action: what, fields: { type, error: err instanceof Error ? err.message : String(err) } },
      env,
    );
  }

  function counted(): void {
    stats.lookups += 1;
    if (stats.lookups % STATS_EVERY === 0) {
      const s = stats;
      logEvent({ level: "info", event: "cache.stats", fields: { ...s, hitRate: Number(hitRate(s).toFixed(4)) } }, env);
    }
  }

  function parse(raw: string | null): Entry | null {
    if (raw === null) return null;
    try {
      const e = JSON.parse(raw) as Entry;
      return typeof e?.g === "number" && typeof e.fresh === "number" && typeof e.stale === "number" ? e : null;
    } catch {
      return null; // an unreadable entry is a miss, and is overwritten by the reload
    }
  }

  async function lookup<T>(tenantId: string, type: string, p: CachePolicy, entryKey: string, lockKey: string, load: () => Promise<T>): Promise<T> {
    counted();
    const gKey = genKey(tenantId, type);
    let raw: string | null;
    let gen: number;
    try {
      const [e, g] = await backend.mget([entryKey, gKey]);
      raw = e;
      gen = Number(g) || 0;
    } catch (err) {
      storeFailed("read", err, tenantId, type);
      stats.loads += 1;
      return roundTrip(await load());
    }

    const entry = parse(raw);
    const t = now();
    if (entry && entry.g === gen && t < entry.fresh) {
      stats.hits += 1;
      return entry.v as T;
    }
    const lockToken = randomUUID();
    const tryLock = async () => {
      try {
        return await backend.set(lockKey, lockToken, lockMs, true);
      } catch (err) {
        storeFailed("lock", err, tenantId, type);
        return true; // no lock to be had: load, as without a cache
      }
    };
    if (entry && entry.g === gen && t < entry.stale) {
      if (!(await tryLock())) {
        stats.staleHits += 1; // another request is reloading it; this one gets the previous answer
        return entry.v as T;
      }
      return loadAndStore(tenantId, type, p, entryKey, lockKey, gen, load);
    }

    stats.misses += 1;
    if (await tryLock()) return loadAndStore(tenantId, type, p, entryKey, lockKey, gen, load);

    // Another instance holds the reload lock: wait for its answer, a short while.
    const deadline = now() + waitMs;
    let step = 25;
    while (now() < deadline) {
      await sleep(step);
      step = Math.min(step * 2, 250);
      try {
        const [e, g] = await backend.mget([entryKey, gKey]);
        const got = parse(e);
        if (got && got.g === (Number(g) || 0) && now() < got.stale) {
          stats.waitedForOtherLoad += 1;
          return got.v as T;
        }
      } catch (err) {
        storeFailed("wait", err, tenantId, type);
        break;
      }
    }
    stats.lockTimeouts += 1;
    return loadAndStore(tenantId, type, p, entryKey, null, gen, load);
  }

  async function loadAndStore<T>(tenantId: string, type: string, p: CachePolicy, entryKey: string, lockKey: string | null, gen: number, load: () => Promise<T>): Promise<T> {
    stats.loads += 1;
    try {
      const value = roundTrip(await load());
      const t = now();
      const fresh = t + Math.round(p.freshSeconds * 1000 * (0.9 + 0.2 * random()));
      const stale = fresh + p.staleSeconds * 1000;
      const json = JSON.stringify({ g: gen, v: value, fresh, stale } satisfies Entry);
      if (Buffer.byteLength(json) > maxBytes) {
        stats.tooLarge += 1;
        logEvent({ level: "warn", event: "cache.too_large", tenantId, fields: { type, bytes: Buffer.byteLength(json), maxBytes } }, env);
        return value;
      }
      try {
        await backend.set(entryKey, json, stale - t);
      } catch (err) {
        storeFailed("write", err, tenantId, type);
      }
      return value;
    } finally {
      if (lockKey) {
        try {
          await backend.del([lockKey]);
        } catch (err) {
          storeFailed("unlock", err, tenantId, type); // the lock expires by itself within lockMs
        }
      }
    }
  }

  return {
    /**
     * The answer for `parts` of `type` for this account: from the cache when it
     * is fresh, else from `load()` (the database), kept for the policy's time.
     * `load` returns plain JSON data (a DTO): the answer is the same shape either way.
     */
    async readThrough<T>(tenantId: string, type: string, parts: readonly (string | number | boolean | null)[], load: () => Promise<T>): Promise<T> {
      const p = policyFor(type);
      refuseSharedTenancy(tenantId);
      const digest = partsDigest(parts);
      const entryKey = tenantCacheKey(tenantId, NAMESPACE, "e", type, digest);
      const lockKey = tenantCacheKey(tenantId, NAMESPACE, "l", type, digest);
      const running = inFlight.get(entryKey);
      if (running) {
        counted();
        stats.coalesced += 1;
        return running as Promise<T>;
      }
      const promise = lookup(tenantId, type, p, entryKey, lockKey, load);
      inFlight.set(entryKey, promise);
      try {
        return await promise;
      } finally {
        inFlight.delete(entryKey);
      }
    },

    /**
     * Clear, for this account, every data type the policy says `event` clears.
     * Call it in the write, once the write has committed. Throws when no policy
     * names the event (a typo would otherwise clear nothing) and when the store
     * cannot be reached (the change would otherwise be shown stale).
     */
    async clearCacheOn(tenantId: string, event: string): Promise<string[]> {
      refuseSharedTenancy(tenantId);
      const types = Object.entries(policies)
        .filter(([, p]) => p.layer === "shared-store" && p.clearedBy.includes(event))
        .map(([type]) => type);
      if (types.length === 0) throw new CacheRefusedError(event, "no cache policy is cleared by this event");
      for (const type of types) {
        const key = genKey(tenantId, type);
        let lastError: unknown;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            await backend.incr(key, genTtlSeconds(policies[type]));
            lastError = undefined;
            break;
          } catch (err) {
            lastError = err;
          }
        }
        if (lastError !== undefined) {
          storeFailed("clear", lastError, tenantId, type);
          throw new Error(`The cache could not be cleared for "${type}" after "${event}"; the change may show stale for up to ${policies[type].freshSeconds + policies[type].staleSeconds} seconds.`);
        }
        stats.clears += 1;
      }
      return types;
    },

    /** Remove every cache entry of one account (account erasure). The number removed. */
    async forgetTenantCache(tenantId: string): Promise<number> {
      const prefix = `${tenantCacheKey(tenantId, NAMESPACE)}:`;
      const keys = await backend.keysWithPrefix(prefix);
      let removed = 0;
      for (let i = 0; i < keys.length; i += 100) removed += await backend.del(keys.slice(i, i + 100));
      return removed;
    },

    stats(): CacheStats {
      return { ...stats };
    },

    resetStats(): void {
      stats = emptyStats();
    },
  };
}

function refuseSharedTenancy(tenantId: string): void {
  if (tenantId === SHARED_TENANCY_ID) {
    throw new CacheRefusedError(tenantId, "in shared tenancy every account has this id; key the cache by the account's own id");
  }
}

/** The answer as it would come back from the cache, so a miss and a hit look the same. */
function roundTrip<T>(value: T): T {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error("A cached load must return JSON data (lib/cache/cache.ts), not undefined or a function.");
  return JSON.parse(json) as T;
}

export type Cache = ReturnType<typeof createCache>;

let shared: Cache | undefined;

/** The app's cache, on its shared store; built on first use. */
export function getCache(): Cache {
  shared ??= createCache({ backend: createCacheBackend() });
  return shared;
}

/** Test-only: forget the shared cache. */
export function resetCacheForTests(): void {
  shared = undefined;
}

export const readThrough: Cache["readThrough"] = (tenantId, type, parts, load) => getCache().readThrough(tenantId, type, parts, load);
export const clearCacheOn: Cache["clearCacheOn"] = (tenantId, event) => getCache().clearCacheOn(tenantId, event);
export const forgetTenantCache: Cache["forgetTenantCache"] = (tenantId) => getCache().forgetTenantCache(tenantId);
export const cacheStats = (): CacheStats => getCache().stats();
