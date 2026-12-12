// requestPasswordResetAfterAnswer (app-business-core issue 1417): the forgot-password
// request's work runs only once the answer has gone, so nothing inside it — a lookup,
// a token, an email, a failure, the time any of it takes — can change the answer, and a
// failure is still recorded (rule 20, fail loudly), never with the address.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import { registerUser, type AppDatabase } from "@/lib/users";
import { passwordResetTokens } from "@/lib/schema";

const holder = vi.hoisted(() => ({
  queueFails: false,
  queued: 0,
  recorded: [] as Array<Record<string, unknown>>,
}));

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

import {
  FORGOT_PASSWORD_ROUTE,
  requestPasswordResetAfterAnswer,
} from "@/lib/password-reset";

const KNOWN = "owner@example.com";
const UNKNOWN = "nobody@example.com";
const OPTIONS = { baseUrl: "https://app.example" };

let client: ReturnType<typeof createMigrationDatabase>;
let db: AppDatabase;
let tasks: Array<() => Promise<void>>;
const schedule = (task: () => Promise<void>) => {
  tasks.push(task);
};

async function tokenRows(): Promise<number> {
  return (await db.select().from(passwordResetTokens).all()).length;
}

beforeEach(async () => {
  client = createMigrationDatabase(":memory:");
  await runMigrations(client);
  db = drizzle(client) as AppDatabase;
  await registerUser(db, { email: KNOWN, password: "long enough pw", name: "Ann" });
  tasks = [];
  holder.queueFails = false;
  holder.queued = 0;
  holder.recorded = [];
});

afterEach(() => {
  client.close();
});

describe("requestPasswordResetAfterAnswer", () => {
  it("starts no work until the answer has gone, for a known or an unknown address", async () => {
    requestPasswordResetAfterAnswer(db, KNOWN, OPTIONS, schedule);
    requestPasswordResetAfterAnswer(db, UNKNOWN, OPTIONS, schedule);
    expect(tasks).toHaveLength(2);
    expect(await tokenRows()).toBe(0);
    expect(holder.queued).toBe(0);

    for (const task of tasks) await task();
    expect(await tokenRows()).toBe(1);
    expect(holder.queued).toBe(1);
    expect(holder.recorded).toEqual([]);
  });

  it("records a failure inside the work, never throws it, and never records the address", async () => {
    holder.queueFails = true;
    requestPasswordResetAfterAnswer(db, KNOWN, OPTIONS, schedule);
    await expect(tasks[0]()).resolves.toBeUndefined();

    expect(holder.recorded).toHaveLength(1);
    const rec = holder.recorded[0];
    expect(rec.route).toBe(FORGOT_PASSWORD_ROUTE);
    expect(rec.method).toBe("POST");
    expect(String(rec.message)).toContain("password-reset request failed");
    expect(String(rec.stack)).toContain("secret-box key missing");
    expect(JSON.stringify(rec)).not.toContain(KNOWN);
  });

  it("an unknown address records nothing even when sending would fail", async () => {
    holder.queueFails = true;
    requestPasswordResetAfterAnswer(db, UNKNOWN, OPTIONS, schedule);
    await tasks[0]();
    expect(holder.queued).toBe(0);
    expect(holder.recorded).toEqual([]);
  });

  it("a schedule that cannot run (outside a request) throws to the caller before any lookup", () => {
    const refuse = () => {
      throw new Error("after() was called outside a request scope");
    };
    expect(() => requestPasswordResetAfterAnswer(db, KNOWN, OPTIONS, refuse)).toThrow(/outside a request/);
  });
});
