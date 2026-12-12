// The staleness policy (config/cache-policy.ts; app-business-core #738 with #737).
// @vitest-environment node

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CACHE_POLICIES,
  NEVER_CACHED,
  NEVER_PATTERN,
  cachePolicyProblems,
  type CachePolicy,
} from "@/config/cache-policy";
import { PERSONAL_DATA_MAP } from "@/config/personal-data";

const ROOT = join(__dirname, "..", "..");
const TABLES = Object.keys(PERSONAL_DATA_MAP);

const account: CachePolicy = {
  layer: "shared-store",
  freshSeconds: 60,
  staleSeconds: 30,
  invalidation: "event",
  clearedBy: ["report.changed"],
  personalData: false,
  reason: "A month's summary; every change clears it.",
};

describe("the template's policy", () => {
  it("keeps every rule", () => {
    expect(cachePolicyProblems(CACHE_POLICIES, TABLES)).toEqual([]);
  });

  it("never caches prices, permissions, inventory counts or account status (Matt #179, R0859)", () => {
    for (const kind of ["pricing", "permissions", "inventory", "account-status"]) expect(NEVER_CACHED).toHaveProperty(kind);
    for (const name of ["price-list", "user-permissions", "inventory-count", "account-status", "member-roles", "stock"]) {
      expect(NEVER_PATTERN.test(name)).toBe(true);
    }
  });

  it("the public file on the CDN is cached for exactly the time its policy says (R0950: static content gets time-based)", () => {
    const route = readFileSync(join(ROOT, "app/.well-known/security.txt/route.ts"), "utf8");
    const maxAge = Number(/public, max-age=(\d+)/.exec(route)?.[1]);
    expect(maxAge).toBe(CACHE_POLICIES["security-txt"].freshSeconds);
    expect(CACHE_POLICIES["security-txt"]).toMatchObject({ layer: "cdn", invalidation: "time", personalData: false });
  });
});

describe("the rules a policy must keep", () => {
  const problems = (p: Partial<CachePolicy>, name = "report-summary") => cachePolicyProblems({ [name]: { ...account, ...p } }, TABLES);

  it("accepts a well-formed account-data policy", () => {
    expect(problems({})).toEqual([]);
  });

  it("refuses never-cached data by name (R0859)", () => {
    expect(problems({}, "pricing").join()).toMatch(/never cached/);
    expect(problems({}, "account-status").join()).toMatch(/never cached/);
  });

  it("account data is cleared by event and names its events (R0860, R0950, R1003)", () => {
    expect(problems({ invalidation: "time" }).join()).toMatch(/cleared by event/);
    expect(problems({ clearedBy: [] }).join()).toMatch(/name the writes/);
  });

  it("CDN content is time-based and never personal or signed-in (R0950; #737: nothing signed-in at the CDN)", () => {
    expect(problems({ layer: "cdn" }).join()).toMatch(/CDN content is cleared by time/);
    expect(problems({ layer: "cdn", invalidation: "time", clearedBy: [], personalData: true, copiesTable: TABLES[0] }).join()).toMatch(/nothing personal or signed-in/);
  });

  it("says how stale and for how long, and every entry expires within a day (R0858, R0949)", () => {
    expect(problems({ reason: "" }).join()).toMatch(/say why/);
    expect(problems({ freshSeconds: 0 }).join()).toMatch(/at least 1/);
    expect(problems({ freshSeconds: 80_000, staleSeconds: 10_000 }).join()).toMatch(/within a day/);
    expect(problems({ staleSeconds: 120 }).join()).toMatch(/may not exceed/);
  });

  it("personal data names a personal-data map table it copies (#737)", () => {
    expect(problems({ personalData: true }).join()).toMatch(/must name the personal-data map table/);
    expect(problems({ personalData: true, copiesTable: "no_such_table" }).join()).toMatch(/not in the personal-data map/);
    expect(problems({ personalData: true, copiesTable: TABLES[0] })).toEqual([]);
  });
});

describe("account erasure clears cached personal data (#737)", () => {
  it("once any policy caches personal data, account deletion calls forgetTenantCache", () => {
    const personal = Object.values(CACHE_POLICIES).some((p) => p.personalData);
    const deletion = readFileSync(join(ROOT, "lib/privacy/deletion.ts"), "utf8");
    expect(personal ? deletion.includes("forgetTenantCache(") : true).toBe(true);
  });
});

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === "node_modules" ? [] : files(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe("one cache, one store client (no second way)", () => {
  const source = [...files(join(ROOT, "app")), ...files(join(ROOT, "lib")), ...files(join(ROOT, "components"))].map((f) => ({
    file: relative(ROOT, f).split("\\").join("/"),
    text: readFileSync(f, "utf8"),
  }));

  it("no other data cache: no unstable_cache, no 'use cache', no page-level revalidate", () => {
    const other = source.filter(({ text }) => /\bunstable_cache\s*\(|["']use cache["']|export\s+const\s+revalidate\s*=/.test(text));
    expect(other.map((s) => s.file)).toEqual([]);
  });

  it("only the shared-store client talks to the store", () => {
    const talkers = source.filter(({ file, text }) => file !== "lib/shared-store.ts" && /Authorization:\s*`Bearer \$\{this\.token\}`/.test(text));
    expect(talkers.map((s) => s.file)).toEqual([]);
  });

  it("the cache itself keeps no copy of an answer in the instance (one layer: R1005)", () => {
    const cache = readFileSync(join(ROOT, "lib/cache/cache.ts"), "utf8");
    // The only map is the in-flight loads, which hold a promise only while it runs.
    expect(cache.match(/new Map</g)).toHaveLength(1);
    expect(cache).toMatch(/inFlight\.delete\(entryKey\)/);
  });
});
