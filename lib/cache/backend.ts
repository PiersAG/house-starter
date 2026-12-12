// Where the data cache keeps its entries (app-business-core #737, #738): the
// app's one shared store, through its one client (lib/shared-store.ts) — the
// same store and key as the rate limits, no new service. The in-memory stand-in
// is for the safe test environment only, chosen by the same rule as the rate
// limiter's (sharedStoreSelection: never on a deployed instance).
//
// Six commands, each documented in Upstash's REST API
// (upstash.com/docs/redis/features/restapi): MGET, SET … PX [NX] (a value with
// its lifetime in one command, NX for the reload lock), DEL, INCR, EXPIRE and
// SCAN … MATCH (to clear one account's entries on erasure).

import "server-only";

import {
  RedisRestClient,
  sharedStoreSelection,
  type FetchLike,
  type SharedStoreClient,
  type SharedStoreEnv,
} from "@/lib/shared-store";

export interface CacheBackend {
  /** The values at `keys`, null where there is none. */
  mget(keys: string[]): Promise<(string | null)[]>;
  /** Write `value` living `ttlMs`; with `onlyIfAbsent`, only when there is none. True when written. */
  set(key: string, value: string, ttlMs: number, onlyIfAbsent?: boolean): Promise<boolean>;
  /** Remove `keys`; how many were there. */
  del(keys: string[]): Promise<number>;
  /** Add one to the counter at `key`, which then lives `ttlSeconds`; the new value. */
  incr(key: string, ttlSeconds: number): Promise<number>;
  /** Every key starting with `prefix`. */
  keysWithPrefix(prefix: string): Promise<string[]>;
}

/** The shared store, through the app's one client. */
export class SharedStoreCacheBackend implements CacheBackend {
  constructor(private readonly client: SharedStoreClient) {}

  async mget(keys: string[]): Promise<(string | null)[]> {
    const result = await this.client.command("MGET", ...keys);
    if (!Array.isArray(result) || result.length !== keys.length) {
      throw new Error("Shared store: MGET answered in an unexpected shape.");
    }
    return result.map((v) => (typeof v === "string" ? v : null));
  }

  async set(key: string, value: string, ttlMs: number, onlyIfAbsent = false): Promise<boolean> {
    const args = ["SET", key, value, "PX", Math.max(1, Math.round(ttlMs))];
    if (onlyIfAbsent) args.push("NX");
    // SET answers "OK" when written and null when NX found the key there.
    return (await this.client.command(...args)) === "OK";
  }

  async del(keys: string[]): Promise<number> {
    if (keys.length === 0) return 0;
    return Number(await this.client.command("DEL", ...keys)) || 0;
  }

  async incr(key: string, ttlSeconds: number): Promise<number> {
    const n = Number(await this.client.command("INCR", key));
    await this.client.command("EXPIRE", key, Math.max(1, Math.round(ttlSeconds)));
    return n;
  }

  async keysWithPrefix(prefix: string): Promise<string[]> {
    const found = new Set<string>();
    let cursor = "0";
    // SCAN walks the key space in pages; a cursor of "0" means it went round.
    for (let page = 0; page < 10_000; page += 1) {
      const answer = await this.client.command("SCAN", cursor, "MATCH", `${globEscape(prefix)}*`, "COUNT", 200);
      if (!Array.isArray(answer) || answer.length !== 2 || !Array.isArray(answer[1])) {
        throw new Error("Shared store: SCAN answered in an unexpected shape.");
      }
      cursor = String(answer[0]);
      for (const k of answer[1]) if (typeof k === "string") found.add(k);
      if (cursor === "0") return [...found];
    }
    throw new Error("Shared store: SCAN did not finish.");
  }
}

/** A Redis MATCH pattern that matches `text` literally. */
function globEscape(text: string): string {
  return text.replace(/[*?[\]\\]/g, (c) => `\\${c}`);
}

/** SAFE-ENVIRONMENT STAND-IN ONLY (see sharedStoreSelection). The clock is injected for tests. */
export class InMemoryCacheBackend implements CacheBackend {
  private readonly entries = new Map<string, { value: string; expiresAt: number }>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  private live(key: string): string | null {
    const e = this.entries.get(key);
    if (!e) return null;
    if (e.expiresAt <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    return e.value;
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    return keys.map((k) => this.live(k));
  }

  async set(key: string, value: string, ttlMs: number, onlyIfAbsent = false): Promise<boolean> {
    if (onlyIfAbsent && this.live(key) !== null) return false;
    this.entries.set(key, { value, expiresAt: this.now() + Math.max(1, Math.round(ttlMs)) });
    return true;
  }

  async del(keys: string[]): Promise<number> {
    let n = 0;
    for (const k of keys) if (this.live(k) !== null && this.entries.delete(k)) n += 1;
    return n;
  }

  async incr(key: string, ttlSeconds: number): Promise<number> {
    const n = (Number(this.live(key)) || 0) + 1;
    this.entries.set(key, { value: String(n), expiresAt: this.now() + Math.max(1, Math.round(ttlSeconds)) * 1000 });
    return n;
  }

  async keysWithPrefix(prefix: string): Promise<string[]> {
    return [...this.entries.keys()].filter((k) => k.startsWith(prefix) && this.live(k) !== null);
  }
}

/** The cache backend for this environment, by the shared store's selection rule. */
export function createCacheBackend(
  env: SharedStoreEnv = process.env as SharedStoreEnv,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): CacheBackend {
  const selected = sharedStoreSelection(env);
  if (selected.kind === "rest") return new SharedStoreCacheBackend(new RedisRestClient(selected.url, selected.token, fetchImpl));
  return new InMemoryCacheBackend();
}
