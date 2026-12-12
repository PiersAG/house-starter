// The one client for the app's shared store (an Upstash-compatible Redis REST
// endpoint). Both users of the store go through it: the rate limits
// (lib/rate-limit.ts) and the data cache (lib/cache/, app-business-core #737 and
// #738). One store, one key (RATE_LIMIT_STORE_URL / RATE_LIMIT_STORE_TOKEN), one
// way to talk to it — never a second client.
//
// WIRE FORM. Each command is POSTed to the store's base URL as one JSON array,
// `["SET", "k", "v", "NX", "PX", 5000]`, the form Upstash documents as "POST
// Command in Body" (upstash.com/docs/redis/features/restapi). Unlike the
// `/<command>/<arg>/…` path form it carries any value — a cached JSON answer —
// in the body rather than the address. A successful answer is `{"result": …}`;
// a refused one is HTTP 400 with `{"error": "…"}`; a bad token is 401. Every
// failure throws: the rate limiter fails closed on it, the cache counts it and
// reads the database instead.
//
// SELECTION is shared too (sharedStoreSelection): the store when its address is
// set; the in-memory stand-in only where the explicit safe-environment flag is
// set AND the instance is not deployed (VERCEL_ENV unset); otherwise refuse to
// start. The reasoning is lib/rate-limit.ts's header.

import "server-only";

import { readSecret } from "@/lib/secrets";

/** Minimal subset of the global `fetch` signature the client relies on. */
export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/** One store command: its name, then its arguments. */
export type StoreArg = string | number;

/** What every shared-store user calls. */
export interface SharedStoreClient {
  command(...args: StoreArg[]): Promise<unknown>;
}

/** The Upstash-compatible REST client. `fetch` is injected for tests. */
export class RedisRestClient implements SharedStoreClient {
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {
    // Trim a trailing slash so the address is always the bare base URL.
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async command(...args: StoreArg[]): Promise<unknown> {
    const res = await this.fetchImpl(this.baseUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(args.map((a) => String(a))),
    });
    const name = String(args[0]);
    if (!res.ok) {
      throw new Error(`Shared store command failed (${res.status}) for "${name}".`);
    }
    const body = (await res.json()) as { result?: unknown; error?: unknown };
    if (body && typeof body === "object" && "error" in body && body.error !== undefined) {
      throw new Error(`Shared store refused "${name}": ${String(body.error)}`);
    }
    return body.result;
  }
}

/** Environment shape the selection reads. Injected in tests for determinism. */
export type SharedStoreEnv = {
  RATE_LIMIT_STORE_URL?: string;
  RATE_LIMIT_STORE_TOKEN?: string;
  RATE_LIMIT_ALLOW_IN_MEMORY?: string;
  /** Set by the platform on every deployed instance; its PRESENCE is the signal. */
  VERCEL_ENV?: string;
};

export type SharedStoreSelection = { kind: "rest"; url: string; token: string } | { kind: "memory" };

/**
 * Which store this instance uses. Throws loudly when neither the shared store
 * nor the explicit safe-environment flag is configured, and when the flag is set
 * on a deployed instance.
 */
export function sharedStoreSelection(env: SharedStoreEnv = process.env as SharedStoreEnv): SharedStoreSelection {
  const url = readSecret("RATE_LIMIT_STORE_URL", env)?.trim();
  if (url) {
    const token = readSecret("RATE_LIMIT_STORE_TOKEN", env)?.trim();
    if (!token) {
      throw new Error(
        "RATE_LIMIT_STORE_URL is set but RATE_LIMIT_STORE_TOKEN is missing. " +
          "The shared rate-limit store requires both.",
      );
    }
    return { kind: "rest", url, token };
  }

  const deployed = (env.VERCEL_ENV ?? "").trim().length > 0;

  if (env.RATE_LIMIT_ALLOW_IN_MEMORY === "true") {
    if (deployed) {
      // The stand-in is refused HERE, not merely discouraged in a comment. A
      // deployed instance that fell back to it would report rate limiting as
      // working while enforcing nothing across instances.
      throw new Error(
        "RATE_LIMIT_STORE_URL is not set, and RATE_LIMIT_ALLOW_IN_MEMORY=true " +
          `cannot be honoured on a deployed instance (VERCEL_ENV=${env.VERCEL_ENV}). ` +
          "The in-memory counter is per-instance and resets on every cold " +
          "start, so on serverless hosting it is not a slower limit — it is no " +
          "limit. Set RATE_LIMIT_STORE_URL and RATE_LIMIT_STORE_TOKEN to a " +
          "shared store (an Upstash-compatible Redis REST endpoint). Refusing " +
          "to serve with rate limiting that does not hold.",
      );
    }
    return { kind: "memory" };
  }

  throw new Error(
    "Rate limiting is not configured. Set RATE_LIMIT_STORE_URL (and " +
      "RATE_LIMIT_STORE_TOKEN) to a shared store such as Upstash Redis. " +
      "Only the safe test environment may set RATE_LIMIT_ALLOW_IN_MEMORY=true " +
      "to use the in-memory stand-in. Refusing to start with no rate limiting.",
  );
}
