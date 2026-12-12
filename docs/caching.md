# Caching: what may be stale, for how long, and in which one place

app-business-core #737 (the cache) and #738 (the staleness policy), built as one
design. Code: `config/cache-policy.ts` (the policy), `lib/cache/cache.ts` (the
cache), `lib/cache/backend.ts` and `lib/shared-store.ts` (the store). Tests:
`tests/unit/cache.test.ts`, `tests/unit/cache-policy.test.ts`,
`tests/unit/shared-store.test.ts`.

## The rules

1. **Say what may be stale first.** Nothing is cached until its data type has an
   entry in `config/cache-policy.ts` with how long it may be shown stale and why.
   The cache refuses any other type. ("First you say what data can be stale";
   "know what you were willing to show stale and for how long" — Matt Murphy
   #179, #205.)
2. **Never cached: prices, permissions, inventory counts, account status** — "not
   for 30 minutes not for 5 minutes not for one minute" (Matt #179) — nor
   sessions, payments, billing or entitlements. `NEVER_CACHED` lists them and a
   data type whose name looks like one is refused.
3. **One layer per data type.** Account data lives only in the shared store
   (cleared by event); public content that is the same for everyone lives only on
   the CDN (by time). The cache keeps no copy in the server instance, so when a
   value changes the shared store is the only layer that has to know — there are
   never "3 layers 3 lifetimes 3 versions of the truth" (Matt #222). Each type
   has its own lifetime: "the mistake is caching everything at the same layer
   with the same lifetime" (Matt #204).
4. **Account data is cleared by the write that changes it** — "event driven
   invalidation means the moment the data changes the cache clears immediately
   and automatically" (Matt #179); "time based expiration is a guess event driven
   invalidation is the system" (Matt #222). The lifetime is only the backstop.
5. **Every key carries the account** (`tenantCacheKey`, `lib/cache-key.ts`): no
   entry can be served to another account. In shared tenancy every account has
   the same id, so the cache refuses it — pass the account's own id.
6. **Nothing signed-in is cached on the CDN.** Signed-in answers are `no-store`
   (`lib/dto.ts`); only public content gets a `public, max-age` header, and its
   policy entry says so (`security-txt`).
7. **Personal data** in a cached answer: the policy names the personal-data map
   table it copies (`copiesTable`), the entry expires (at most a day), and account
   deletion calls `forgetTenantCache(tenantId)` (the policy test fails until it
   does).

## How to cache something

```ts
import { readThrough, clearCacheOn } from "@/lib/cache/cache";

// the read — `load` returns plain JSON (a DTO), the answer is the same shape either way
const summary = await readThrough(tenantId, "job-summary", [from, to], () => loadJobSummary(db, from, to));

// the write — once it has committed
await clearCacheOn(tenantId, "jobs.changed");
```

and in `config/cache-policy.ts`:

```ts
"job-summary": {
  layer: "shared-store",
  freshSeconds: 60,
  staleSeconds: 30,
  invalidation: "event",
  clearedBy: ["jobs.changed"],
  personalData: false,
  reason: "Totals for the dashboard; every job change clears them, and a minute is the backstop.",
},
```

`clearCacheOn` throws when no policy names the event (a misspelt event would
otherwise clear nothing) and when the store cannot be reached (the change would
otherwise be shown stale).

## What to cache: the queries that run the most and change the least

"Find the queries that run the most and change the least those are your caching
candidates" (Matt #204). Before adding an entry:

1. **Count.** For each query a page or route runs, note how often it runs (every
   request, every dashboard view, once a day) and how often its data changes.
2. **Pick.** A candidate runs far more often than it changes, and is expensive —
   "that analytics dashboard loading 8 joins across 4 tables … hash the result,
   invalidate on write" (Matt #243). The cache keys each answer by a hash of the
   lookup's parts (`partsDigest`) and clears it on write.
3. **Classify.** Never-cached data stays uncached however hot it is (rule 2).
4. **Measure.** `cacheStats()` counts lookups, hits, stale answers and database
   loads, and a summary (`cache.stats`, with `hitRate`) is logged every 500
   lookups. "Hit rate tells you whether it's working; database query count tells
   you whether the load has dropped" (Matt #204). A low hit rate means the data
   changes too often to cache: take the entry out.

Cheap queries (one indexed row) are not worth a cache: the store round trip costs
about as much as the database's.

## Stampede protection

"Your cache expires, 1000 users request the same data at the same moment and
every request hits the database simultaneously" (Matt #179); "without protection
your database sees a spike every time a popular key expires" (Matt #205);
"locking, request coalescing, stale-while-revalidate — these are not advanced
topics" (Matt #222). The cache does all three:

- **Request coalescing:** requests in one server instance for the same answer
  share one load.
- **Locking:** across instances, one request takes a short lock in the store
  (`SET … NX PX`) and loads; the others wait for its answer (at most 3 seconds,
  then load themselves).
- **Stale-while-revalidate:** within a policy's `staleSeconds`, the others are
  served the previous answer while the one request reloads.
- **Spread lifetimes:** each entry lives its policy's time ±10%, so popular keys
  do not all expire together.

## The store

The data cache uses the app's one shared store — the Upstash Redis REST endpoint
the rate limits use (`RATE_LIMIT_STORE_URL`, `RATE_LIMIT_STORE_TOKEN`) — through
the one client, `lib/shared-store.ts`. No new service or key. Commands go as
Upstash's documented "command in body" JSON array; the cache uses MGET, SET … PX
[NX], DEL, INCR, EXPIRE and SCAN. A store failure on a read is logged
(`cache.store_failed`) and answered from the database; it never serves a wrong
answer. The free plan's monthly command allowance is shared with the rate limits:
a cached read costs 1 command on a hit, about 4 on a miss.

## The template's own reads

The template caches no account data today: none of its reads is both frequent and
slow-changing outside the never-cached kinds.

| Read | How often | Changes | Verdict |
|---|---|---|---|
| Session and revoked-session check | every signed-in request | at sign-out | never cached (sessions) |
| Account's database and its status | every signed-in request | rarely | never cached (account status) |
| Plan, subscription, entitlements, credits | billing pages and gated actions | at any payment | never cached (billing, entitlements) |
| Settings (`lib/settings/resolver.ts`) | each capability read | when the owner saves | mostly billing keys; one row each by key — not worth a cache today |
| App name (`lib/branding.ts`) | every page render | when the operator sets it | the same for every account, so it has no account key; one catalog row — not cached |
| Payment requests, messages, jobs | their pages | often | change too often |
| `/.well-known/security.txt` | public | with a release | CDN, one day (`security-txt`) |

An app's own features — reports, dashboards, lookups — are where candidates
appear: apply the method above to each.
