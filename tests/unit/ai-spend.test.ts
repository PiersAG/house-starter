// @vitest-environment node
//
// Per-person and whole-app caps on AI use (app-business-core issue 1122), on a real database.

import { beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import { aiUsage } from "@/lib/schema";
import { costMicros, databaseBudget, mostItCanCost, pricesSet } from "@/lib/ai/spend";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import { createUser, type AppDatabase } from "@/lib/users";
import { ON } from "./ai-fixture";

let db: AppDatabase;
let ann: string;
let bob: string;
const NOON = new Date("2026-12-17T12:00:00Z");
const limits = { ...ON.limits, perUserDailyUsd: 0.5, perUserMonthlyUsd: 1, appDailyUsd: 0.8, maxRecordsPerUserPerDay: 100 };

const budget = (user: string, at = NOON, over: Partial<typeof limits> = {}) =>
  databaseBudget(db, user, { model: "test-model", limits: { ...limits, ...over } }, () => at);
const ask = (user: string, usd: number, at = NOON, records = 0, over: Partial<typeof limits> = {}) =>
  budget(user, at, over).reserve({ feature: "f", maxCostMicros: Math.round(usd * 1e6), records });

beforeEach(async () => {
  const client = createMigrationDatabase(":memory:");
  await runMigrations(client);
  db = drizzle(client) as AppDatabase;
  ann = (await createUser(db, { email: "ann@example.com", passwordHash: "hash" })).id;
  bob = (await createUser(db, { email: "bob@example.com", passwordHash: "hash" })).id;
});

describe("what a call costs", () => {
  it("is the provider's prices times its tokens, in millionths of a dollar, rounded up", () => {
    expect(costMicros(ON, 57_000, 800)).toBe(57_000 * 3 + 800 * 15);
    expect(costMicros({ usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 0.1 }, 1, 0)).toBe(1);
  });

  it("is never more than its reservation: a token is at least one byte", () => {
    expect(mostItCanCost(ON, "café", 10)).toBe(5 * 3 + 10 * 15);
  });

  it("is unknown when a price is missing", () => {
    expect(pricesSet(ON)).toBe(true);
    for (const bad of [0, -1, Number.NaN, Infinity]) {
      expect(pricesSet({ ...ON, usdPerMillionInputTokens: bad })).toBe(false);
      expect(pricesSet({ ...ON, usdPerMillionOutputTokens: bad })).toBe(false);
    }
  });
});

describe("the caps", () => {
  it("a person's day: refused once the next question could pass it, free again the next day", async () => {
    expect(await ask(ann, 0.3)).toHaveProperty("id");
    expect(await ask(ann, 0.3)).toBe("user_day");
    expect(await ask(ann, 0.2)).toHaveProperty("id");
    expect(await ask(ann, 0.01)).toBe("user_day");
    expect(await ask(ann, 0.3, new Date("2026-12-18T00:00:00Z"))).toHaveProperty("id");
  });

  it("a person's month, across days", async () => {
    for (const day of ["10", "11"]) await ask(ann, 0.45, new Date(`2026-12-${day}T09:00:00Z`));
    expect(await ask(ann, 0.2)).toBe("user_month");
    expect(await ask(ann, 0.2, new Date("2027-01-01T00:00:00Z"))).toHaveProperty("id");
  });

  it("the whole app's day, counting everybody", async () => {
    await ask(ann, 0.45);
    expect(await ask(bob, 0.4)).toBe("app_day");
    expect(await ask(bob, 0.3)).toHaveProperty("id");
  });

  it("records: an export taken in batches runs out", async () => {
    expect(await ask(ann, 0.001, NOON, 50)).toHaveProperty("id");
    expect(await ask(ann, 0.001, NOON, 50)).toHaveProperty("id");
    expect(await ask(ann, 0.001, NOON, 1)).toBe("user_records");
    expect(await ask(bob, 0.001, NOON, 50)).toHaveProperty("id");
  });

  it("questions asked at the same moment cannot pass a cap together", async () => {
    const all = await Promise.all(Array.from({ length: 10 }, () => ask(ann, 0.1)));
    expect(all.filter((r) => typeof r === "object")).toHaveLength(5);
    expect(await db.select().from(aiUsage).all()).toHaveLength(5);
  });

  it("the real cost replaces the reservation and gives the room back", async () => {
    const b = budget(ann);
    const held = await b.reserve({ feature: "f", maxCostMicros: 450_000, records: 3 });
    if (typeof held === "string") throw new Error(held);
    expect(await ask(ann, 0.1)).toBe("user_day");
    await b.settle(held, { inputTokens: 1000, outputTokens: 100 }, 4500);
    expect(await ask(ann, 0.1)).toHaveProperty("id");
    const row = (await db.select().from(aiUsage).all()).find((r) => r.settled)!;
    expect(row).toMatchObject({ userId: ann, feature: "f", model: "test-model", records: 3, inputTokens: 1000, outputTokens: 100, costMicros: 4500 });
    expect(row.createdAt).toEqual(NOON);
  });

  it("uses the clock when given none", async () => {
    const result = await databaseBudget(db, ann, { model: "m", limits }).reserve({ feature: "f", maxCostMicros: 1, records: 0 });
    expect(result).toHaveProperty("id");
    const [row] = await db.select().from(aiUsage).all();
    expect(Math.abs(row.createdAt.getTime() - Date.now())).toBeLessThan(60_000);
  });
});
