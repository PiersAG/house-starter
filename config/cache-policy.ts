// What this app may show stale, for how long, and in which one place
// (app-business-core #738 with #737; Matt Murphy #179, #204, #205, #222, #243).
//
// "First you say what data can be stale" — so nothing is cached until it has an
// entry here. lib/cache/cache.ts refuses any data type with no entry, and any
// data type in NEVER_CACHED, before it touches the store.
//
// THE RULES (checked by assertCachePolicies when the cache starts, and by
// tests/unit/cache-policy.test.ts):
//   * Prices, permissions, inventory counts and account status are never cached
//     — "not for 30 minutes not for 5 minutes not for one minute" (Matt #179).
//     Nor are sessions, payments, billing or entitlements, which decide what a
//     person may do or pay. NEVER_CACHED lists them and NEVER_PATTERN refuses a
//     data type whose name looks like one.
//   * ONE layer per data type, and one lifetime per layer entry: "3 layers 3
//     lifetimes 3 versions of the truth" (Matt #222) cannot happen because a
//     type lives in exactly one place. There is no in-process copy of cached
//     data (lib/cache/cache.ts keeps only the in-flight load, which holds no
//     answer once it settles), so when a value changes the shared store is the
//     only layer that has to know, and it knows first.
//   * Account data (the shared store) is cleared by EVENT: every shared-store
//     type names the writes that clear it (`clearedBy`), and the write calls
//     clearCacheOn() the moment it commits (Matt #179, #205, #222: "time based
//     expiration is a guess event driven invalidation is the system"). Its
//     lifetime is only the backstop.
//   * Public, unchanging content goes on the CDN by TIME, and nothing signed-in
//     is ever cached there (Matt #205: "static content gets time-based user data
//     gets event-based").
//   * Every entry expires: freshSeconds plus staleSeconds is at most a day.
//   * A type holding personal data names the personal-data map table it copies
//     (config/personal-data.ts) and is cleared on account erasure
//     (forgetTenantCache, lib/cache/cache.ts; held by the policy test).
//
// HOW AN APP ADDS ONE: docs/caching.md — find the queries that run the most and
// change the least, measure them (cacheStats: hit rate and database loads), and
// add the entry here with the reason it may be stale for that long.

export type CacheLayer = "shared-store" | "cdn";
export type Invalidation = "event" | "time";

export interface CachePolicy {
  /** The one place this data type is kept. */
  layer: CacheLayer;
  /** Seconds an answer is served as current. */
  freshSeconds: number;
  /**
   * Seconds after that it may still be served while ONE request reloads it
   * (stale-while-revalidate). 0 = never served past freshSeconds.
   */
  staleSeconds: number;
  /** "event" for account data (cleared by its writes), "time" for public content. */
  invalidation: Invalidation;
  /** The write events that clear it at once (clearCacheOn). Empty for "time". */
  clearedBy: readonly string[];
  /** Whether a cached answer can identify a person. */
  personalData: boolean;
  /** For personal data: the personal-data map table whose data it copies. */
  copiesTable?: string;
  /** Why this data may be shown this stale — the decision, in plain words. */
  reason: string;
}

/** Data that is never cached, with the reason (Matt Murphy #179). */
export const NEVER_CACHED = {
  pricing: "A price must be the price now: a stale price charges the wrong amount.",
  permissions: "A removed permission must stop working at once.",
  inventory: "A stale count sells what is not there.",
  "account-status": "A closed, suspended or lapsed account must stop at once.",
  sessions: "Signing out, or a device signed out, must take effect at once.",
  payments: "Money moved must show as moved.",
  billing: "What an account owes or has paid decides what it may do.",
  entitlements: "What a plan includes decides what an account may do.",
} as const;

/** A data-type name that looks like never-cached data is refused too. */
export const NEVER_PATTERN =
  /pric|permission|role|inventor|stock|status|session|payment|billing|invoice|subscription|entitle|credit|balance|plan/i;

/** The longest an entry may live, fresh plus stale. */
export const MAX_LIFETIME_SECONDS = 86_400;

/**
 * The template's entries. Account data starts empty: the template has no query
 * that runs often and changes rarely (docs/caching.md, "The template's reads").
 * An app adds its own here.
 */
export const CACHE_POLICIES: Readonly<Record<string, CachePolicy>> = {
  // app/.well-known/security.txt/route.ts — public, the same for everyone,
  // changes only on a release.
  "security-txt": {
    layer: "cdn",
    freshSeconds: 86_400,
    staleSeconds: 0,
    invalidation: "time",
    clearedBy: [],
    personalData: false,
    reason: "Public contact details for security reports; they change only with a release, so a day is fine.",
  },
};

/** Every problem with a set of policies; empty when they keep the rules. */
export function cachePolicyProblems(
  policies: Readonly<Record<string, CachePolicy>>,
  personalTables: readonly string[] = [],
): string[] {
  const problems: string[] = [];
  for (const [type, p] of Object.entries(policies)) {
    const at = `cache policy "${type}"`;
    if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(type)) problems.push(`${at}: name must be lower-case words joined by "-"`);
    if (type in NEVER_CACHED || NEVER_PATTERN.test(type)) problems.push(`${at}: this kind of data is never cached`);
    if (!Number.isInteger(p.freshSeconds) || p.freshSeconds < 1) problems.push(`${at}: freshSeconds must be a whole number of seconds, at least 1`);
    if (!Number.isInteger(p.staleSeconds) || p.staleSeconds < 0) problems.push(`${at}: staleSeconds must be 0 or more`);
    if (p.staleSeconds > p.freshSeconds) problems.push(`${at}: staleSeconds may not exceed freshSeconds`);
    if (p.freshSeconds + p.staleSeconds > MAX_LIFETIME_SECONDS) problems.push(`${at}: every entry must expire within a day`);
    if (!p.reason || p.reason.trim().length < 10) problems.push(`${at}: say why it may be stale for that long`);
    if (p.layer === "shared-store") {
      if (p.invalidation !== "event") problems.push(`${at}: account data is cleared by event, not only by time`);
      if (p.clearedBy.length === 0) problems.push(`${at}: name the writes that clear it (clearedBy)`);
      for (const e of p.clearedBy) {
        if (!/^[a-z0-9][a-z0-9.-]{0,80}$/.test(e)) problems.push(`${at}: event "${e}" must be lower-case words joined by "." or "-"`);
      }
    } else {
      if (p.invalidation !== "time") problems.push(`${at}: CDN content is cleared by time`);
      if (p.clearedBy.length > 0) problems.push(`${at}: CDN content has no clearing events`);
      if (p.personalData) problems.push(`${at}: nothing personal or signed-in is cached on the CDN`);
    }
    if (p.personalData) {
      if (!p.copiesTable) problems.push(`${at}: personal data must name the personal-data map table it copies`);
      else if (!personalTables.includes(p.copiesTable)) problems.push(`${at}: table "${p.copiesTable}" is not in the personal-data map`);
    }
  }
  return problems;
}

/** Throws with every problem when a set of policies breaks a rule. */
export function assertCachePolicies(
  policies: Readonly<Record<string, CachePolicy>>,
  personalTables: readonly string[] = [],
): void {
  const problems = cachePolicyProblems(policies, personalTables);
  if (problems.length > 0) throw new Error(`config/cache-policy.ts: ${problems.join("; ")}`);
}
