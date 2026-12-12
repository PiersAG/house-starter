// The forgot-password route, driven through its REAL handler (app-business-core issue
// 1417): it answers with exactly the same status and body for a known and an unknown
// address, whatever happens inside — here a forced failure for the known address (the
// background queue cannot seal its job, as when the secret-box key is missing) — and it
// answers before any of that work starts, so the time it takes cannot tell them apart
// either. The failure is still recorded (rule 20), without the address.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import { registerUser, type AppDatabase } from "@/lib/users";
import { passwordResetTokens } from "@/lib/schema";
import { resetRateLimiterForTests } from "@/lib/rate-limit";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  tasks: [] as Array<() => Promise<void>>,
  queueFails: false,
  queued: 0,
  recorded: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/server", async (importOriginal) => {
  const real = (await importOriginal()) as typeof import("next/server");
  return {
    ...real,
    after: (task: () => Promise<void>) => {
      holder.tasks.push(task);
    },
  };
});
vi.mock("@/lib/catalog", () => ({
  get catalogDb() {
    return holder.db;
  },
  getCatalogDb: () => holder.db,
}));
// The request token is lib/csrf.ts's own concern (tests/unit/csrf.test.ts).
vi.mock("@/lib/csrf", () => ({ verifySameOrigin: () => null }));
vi.mock("@/lib/abuse/route-limit", () => ({ withRouteLimit: (_n: string, handler: unknown) => handler }));
vi.mock("@/lib/jobs/email", () => ({
  queueEmail: async () => {
    holder.queued += 1;
    if (holder.queueFails) throw new Error("secret-box key missing: cannot seal the job");
  },
}));
vi.mock("@/lib/observability/error-log", () => ({
  recordError: async (input: Record<string, unknown>) => {
    holder.recorded.push(input);
    return true;
  },
}));

// Imported after the mocks are registered.
import { POST } from "@/app/api/auth/forgot-password/route";

const KNOWN = "owner@example.com";
const UNKNOWN = "nobody@example.com";
let db: AppDatabase;
let address = 0;

function forgot(email: string): Request {
  address += 1;
  return new Request("https://app.example/api/auth/forgot-password", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${address}` },
    body: JSON.stringify({ email }),
  });
}

async function answer(email: string): Promise<{ status: number; body: string; tasksAtAnswer: number }> {
  const before = holder.tasks.length;
  const res = await POST(forgot(email));
  const body = await res.text();
  return { status: res.status, body, tasksAtAnswer: holder.tasks.length - before };
}

async function runAfterWork(): Promise<void> {
  const tasks = holder.tasks.splice(0);
  for (const task of tasks) await task();
}

beforeEach(async () => {
  const c = createMigrationDatabase(":memory:");
  await runMigrations(c);
  db = drizzle(c) as AppDatabase;
  holder.db = db;
  await registerUser(db, { email: KNOWN, password: "long enough pw", name: "Ann" });
  resetRateLimiterForTests();
  holder.tasks = [];
  holder.queueFails = false;
  holder.queued = 0;
  holder.recorded = [];
});

describe("forgot-password answers the same for known and unknown addresses", () => {
  it("a forced failure for a known address answers exactly as an unknown address does", async () => {
    holder.queueFails = true;
    const known = await answer(KNOWN);
    const unknown = await answer(UNKNOWN);

    expect(known.status).toBe(200);
    expect(known.status).toBe(unknown.status);
    expect(known.body).toBe(unknown.body);

    // The failure happens only after the answer, and is recorded without the address.
    await runAfterWork();
    expect(holder.queued).toBe(1);
    expect(holder.recorded).toHaveLength(1);
    expect(holder.recorded[0].route).toBe("/api/auth/forgot-password");
    expect(JSON.stringify(holder.recorded[0])).not.toContain(KNOWN);
  });

  it("answers before any work about the address starts, so its timing cannot differ", async () => {
    const known = await answer(KNOWN);
    // At the moment of the answer: one task waiting, no lookup's result written, no email.
    expect(known.tasksAtAnswer).toBe(1);
    expect((await db.select().from(passwordResetTokens).all()).length).toBe(0);
    expect(holder.queued).toBe(0);

    const unknown = await answer(UNKNOWN);
    expect(unknown.tasksAtAnswer).toBe(1);
    expect(unknown.status).toBe(known.status);
    expect(unknown.body).toBe(known.body);

    // The work still happens, after the answer: the known address gets its link.
    await runAfterWork();
    expect((await db.select().from(passwordResetTokens).all()).length).toBe(1);
    expect(holder.queued).toBe(1);
    expect(holder.recorded).toEqual([]);
  });

  it("a malformed address is refused before anything is scheduled", async () => {
    const bad = await answer("not-an-email");
    expect(bad.status).toBe(400);
    expect(bad.tasksAtAnswer).toBe(0);
  });
});
