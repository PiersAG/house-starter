// @vitest-environment node
//
// POST /api/ai/[feature] in BOTH states (app-business-core issue 1122; capability-model-spec
// R3). The first block is posture-aware: the ai-matrix CI job runs this file with
// `ai_features` flipped ON and OFF (scripts/set-flag.mjs), so each leg proves its own half. The
// second drives the whole route, switched on, with a stand-in provider and a real database.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import type { AppDatabase } from "@/lib/users";

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string } },
  forged: null as Response | null,
  unpaid: null as Response | null,
  db: null as unknown,
  errors: [] as { message: string }[],
  answer: (() => "Yes.") as () => string,
  calls: 0,
}));
vi.mock("@/lib/auth", () => ({ auth: async () => h.session }));
vi.mock("@/lib/csrf", () => ({ verifyCsrf: () => h.forged }));
vi.mock("@/lib/billing/enforce", () => ({ enforcePaidApi: async () => h.unpaid }));
vi.mock("@/lib/tenant-context", () => ({ requireTenantId: async () => "t1" }));
vi.mock("@/lib/catalog", () => ({
  catalogDb: new Proxy({}, { get: (_t, key) => Reflect.get(h.db as object, key) }),
}));
vi.mock("@/lib/observability/error-log", async (importOriginal) => ({
  ...((await importOriginal()) as object),
  recordError: async (e: { message: string }) => (h.errors.push(e), true),
  errorCountSince: async () => 0,
}));
vi.mock("@/lib/ai/features", async () => ({ AI_FEATURES: [(await import("./ai-fixture")).feature] }));
vi.mock("@/lib/ai/provider", () => ({
  aiProvider: {
    complete: async () => {
      h.calls += 1;
      return { text: h.answer(), finish: "stop", usage: { inputTokens: 1000, outputTokens: 100 } };
    },
  },
}));

import { aiConfig } from "@/config/ai";
import { ROUTE_LIMITS } from "@/config/rate-limits";
import { POST } from "@/app/api/ai/[feature]/route";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import { resetRateLimiterForTests } from "@/lib/rate-limit";
import { createUser } from "@/lib/users";
import { aiUsage } from "@/lib/schema";

const POSTURE = aiConfig.enabled;
const ask = (body: unknown = { question: "Which is cheapest?" }, name = "service-help") =>
  POST(
    new Request(`https://app.test/api/ai/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ feature: name }) },
  );

beforeEach(async () => {
  const client = createMigrationDatabase(":memory:");
  await runMigrations(client);
  const db = drizzle(client) as AppDatabase;
  const user = await createUser(db, { email: "ann@example.com", passwordHash: "hash" });
  Object.assign(h, { db, session: { user: { id: user.id, email: user.email } }, forged: null, unpaid: null, errors: [], answer: () => "Yes.", calls: 0 });
  Object.assign(aiConfig, { enabled: POSTURE, model: "", providerId: "", usdPerMillionInputTokens: 0, usdPerMillionOutputTokens: 0 });
  resetRateLimiterForTests();
});

describe.runIf(!POSTURE)("ai_features OFF", () => {
  it("the route is absent, signed in or not, and the provider is never called", async () => {
    expect((await ask()).status).toBe(404);
    h.session = null;
    expect((await ask()).status).toBe(404);
    expect(h.calls).toBe(0);
  });
});

describe.runIf(POSTURE)("ai_features ON, as the template ships it", () => {
  it("the route is there but asks nothing until a model and its prices are set", async () => {
    const response = await ask();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ kind: "unavailable" });
    expect(h.calls).toBe(0);
  });
});

describe("the route, switched on and set up", () => {
  beforeEach(() => {
    Object.assign(aiConfig, { enabled: true, model: "m", providerId: "p", usdPerMillionInputTokens: 3, usdPerMillionOutputTokens: 15 });
  });

  it("answers, stores nothing in a browser or cache, and writes down the cost", async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ kind: "answer", text: "Yes." });
    const rows = await (h.db as AppDatabase).select().from(aiUsage).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ settled: true, costMicros: 4500, records: 2 });
    expect(JSON.stringify(rows)).not.toContain("cheapest");
  });

  it("a withheld answer is a 200 with words to show, never an error page", async () => {
    h.answer = () => Array(40).fill("- a service").join("\n");
    const response = await ask();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.kind).toBe("refused");
    expect(body.text).toMatch(/too much to list/);
    expect(h.errors).toHaveLength(1);
  });

  it("a person over their cap gets a 429 with words to show", async () => {
    const { id } = h.session!.user;
    await (h.db as AppDatabase).insert(aiUsage).values({ id: "spent", userId: id, feature: "f", model: "m", costMicros: 499_999, createdAt: new Date() }).run();
    const response = await ask();
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ kind: "limit", text: expect.stringContaining("today's limit") });
    expect(h.calls).toBe(0);
  });

  it("refuses before it asks: signed out, forged, unpaid, unknown feature, no question", async () => {
    expect((await ask({ question: " " })).status).toBe(400);
    expect((await ask({ question: "x".repeat(aiConfig.limits.maxQuestionChars + 1) })).status).toBe(400);
    expect((await ask("not json")).status).toBe(400);
    expect((await ask(undefined, "nothing-here")).status).toBe(404);
    h.unpaid = new Response(null, { status: 402 });
    expect((await ask()).status).toBe(402);
    h.forged = new Response(null, { status: 403 });
    expect((await ask()).status).toBe(403);
    h.session = null;
    expect((await ask()).status).toBe(401);
    expect(h.calls).toBe(0);
  });

  it("is limited more tightly than any ordinary route, and refused when the count cannot be read", () => {
    const { failClosed, perClient, perAccount } = ROUTE_LIMITS["ai.ask"];
    expect(failClosed).toBe(true);
    expect(perClient.limit).toBeLessThan(ROUTE_LIMITS["app.default"].perClient.limit);
    expect(perAccount.limit).toBeLessThan(ROUTE_LIMITS["app.default"].perAccount.limit);
  });
});
