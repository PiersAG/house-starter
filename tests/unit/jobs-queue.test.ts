// @vitest-environment node
//
// The background job queue (app-business-core issue 786; wiki/specs/background-jobs-spec.md
// in app-business-core). One test, or group, per requirement line of the ticket:
//
//   R1132 Matt #256 "create a job record, return a job ID immediately"      → "returns at once"
//   R1134 Matt #256 "check if that key exists, if it does return the job"    → "one key, one job"
//   R1133 Matt #256 "retries with exponential backoff … a notification"      → "retries", "done notice"
//   R0850 Matt #176 "if a receipt e-mail fails the checkout still succeeded" → "a failing job never fails the request"
//   R0851 Matt #176 "log every failed job and alert when a failure spikes"  → "logs and alerts"
//   R1214/R1335/R1336 Matt #278, #317 "queue … AI calls don't happen all at once; batching" → "spreads out"
//
// Always tests the queue ON (the switch's posture is tested in jobs-both-states.test.ts).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import { eq } from "drizzle-orm";
import type { Client } from "@libsql/client";

const logged = vi.hoisted(() => ({ events: [] as Array<{ level: string; event: string; fields?: Record<string, unknown> }>, errors: [] as Array<{ message: string; context?: Record<string, unknown> | null }> }));
vi.mock("@/lib/observability/log", async (orig) => ({
  ...(await orig<typeof import("@/lib/observability/log")>()),
  logEvent: (input: { level: string; event: string; fields?: Record<string, unknown> }) => {
    logged.events.push(input);
  },
}));
vi.mock("@/lib/observability/error-log", async (orig) => ({
  ...(await orig<typeof import("@/lib/observability/error-log")>()),
  recordError: async (input: { message: string; context?: Record<string, unknown> | null }) => {
    logged.errors.push(input);
    return true;
  },
}));

import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";
import { createUser } from "@/lib/users";
import { jobs } from "@/lib/schema";
import { jobsConfig, type JobsConfig } from "@/config/jobs";
import { enqueueJob, jobForAccount, jobPayload, submitJob } from "@/lib/jobs/queue";
import { PermanentJobError, registerJobKind } from "@/lib/jobs/registry";
import { jobsHealth, runDueJobs } from "@/lib/jobs/runner";
import { retryDelaySeconds } from "@/lib/jobs/backoff";
import { openPayload, sealPayload } from "@/lib/jobs/seal";
import { __onScheduleForTests } from "@/lib/jobs/schedule";
import { clearCapturedEmails, getCapturedEmails } from "@/lib/email/send";

const ON: JobsConfig = { ...jobsConfig, enabled: true };

let client: Client;
let db: AppDatabase;
let scheduled: number;

// Test job kinds: one that records what it ran, one that fails a set number of times, one
// that is slow and limited to one at a time, one that tells its person when done.
const ran: string[] = [];
const failuresLeft = new Map<string, number>();
registerJobKind<{ note: string }>({
  kind: "test.record",
  maxRunSeconds: 5,
  concurrency: 10,
  async run({ note }) {
    ran.push(note);
  },
});
registerJobKind<{ note: string }>({
  kind: "test.flaky",
  maxRunSeconds: 5,
  concurrency: 10,
  async run({ note }) {
    const left = failuresLeft.get(note) ?? 0;
    if (left > 0) {
      failuresLeft.set(note, left - 1);
      throw new Error("the email provider answered 503");
    }
    ran.push(note);
  },
});
registerJobKind<{ note: string }>({
  kind: "test.broken",
  maxRunSeconds: 5,
  concurrency: 10,
  async run() {
    throw new PermanentJobError("the address does not exist");
  },
});
registerJobKind<{ note: string }>({
  kind: "test.one-at-a-time",
  maxRunSeconds: 5,
  concurrency: 1,
  async run({ note }) {
    ran.push(note);
  },
});
registerJobKind<{ note: string }>({
  kind: "test.export",
  maxRunSeconds: 5,
  concurrency: 2,
  doneNotice: { what: "Your export", path: "/dashboard" },
  async run({ note }) {
    ran.push(note);
  },
});

const at = (iso: string) => new Date(iso);
const T0 = at("2026-12-11T10:00:00Z");

beforeEach(async () => {
  client = createMigrationDatabase(":memory:");
  await runMigrations(client);
  db = drizzle(client) as AppDatabase;
  process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.EMAIL_SEND_MODE = "log";
  process.env.APP_CANONICAL_URL = "https://app.example.com";
  ran.length = 0;
  failuresLeft.clear();
  logged.events.length = 0;
  logged.errors.length = 0;
  clearCapturedEmails();
  scheduled = 0;
  __onScheduleForTests(() => {
    scheduled++;
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  client.close();
  __onScheduleForTests(null);
  delete process.env.MFA_ENCRYPTION_KEY;
  delete process.env.EMAIL_SEND_MODE;
  delete process.env.APP_CANONICAL_URL;
  vi.restoreAllMocks();
});

const run = (now: Date, config: JobsConfig = ON) => runDueJobs(db, { now: () => now, config, random: () => 0.5 });
const row = async (id: string) => (await db.select().from(jobs).where(eq(jobs.id, id)).all())[0];

describe("returns at once (R1132)", () => {
  it("writes a job record and returns its id without doing the work, then asks for a run after the answer", async () => {
    const job = await submitJob(db, { kind: "test.record", payload: { note: "export" } }, { now: T0, config: ON });
    expect(job).toMatchObject({ status: "queued", existing: false, ranInline: false });
    expect(job.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(ran).toEqual([]);
    expect(scheduled).toBe(1);
    expect((await row(job.id)).status).toBe("queued");
    const report = await run(T0);
    expect(report.done).toBe(1);
    expect(ran).toEqual(["export"]);
    expect(await row(job.id)).toMatchObject({ status: "done", attempts: 1, lastError: null });
  });

  it("refuses a job kind nobody registered, in the request that made it", async () => {
    await expect(submitJob(db, { kind: "test.unknown", payload: {} }, { config: ON })).rejects.toThrow(/no job kind/);
  });
});

describe("one key, one job (R1134)", () => {
  it("a second request with the same key returns the existing job, and nothing runs twice", async () => {
    const a = await submitJob(db, { kind: "test.record", payload: { note: "a" }, key: "k-1", userId: "u1" }, { now: T0, config: ON });
    const b = await submitJob(db, { kind: "test.record", payload: { note: "b" }, key: "k-1", userId: "u1" }, { now: T0, config: ON });
    expect(b).toMatchObject({ id: a.id, existing: true });
    expect(scheduled).toBe(1);
    await run(T0);
    expect(ran).toEqual(["a"]);
  });

  it("the same key from another account, or for another kind, is another job; the key is stored only as a hash", async () => {
    const a = await enqueueJob(db, { kind: "test.record", payload: { note: "a" }, key: "k-1", userId: "u1" }, T0);
    const b = await enqueueJob(db, { kind: "test.record", payload: { note: "b" }, key: "k-1", userId: "u2" }, T0);
    const c = await enqueueJob(db, { kind: "test.flaky", payload: { note: "c" }, key: "k-1", userId: "u1" }, T0);
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
    const keys = (await db.select({ k: jobs.idempotencyKey }).from(jobs).all()).map((r) => r.k);
    expect(keys.every((k) => /^[0-9a-f]{64}$/.test(k ?? ""))).toBe(true);
  });
});

describe("retries with exponential backoff (R1133)", () => {
  it("each wait doubles from the base, half of it random, never past the cap", () => {
    const cfg = { retryBaseSeconds: 30, retryMaxSeconds: 600 };
    expect([1, 2, 3, 4].map((n) => retryDelaySeconds(n, cfg, () => 1))).toEqual([30, 60, 120, 240]);
    expect([1, 2, 3, 4].map((n) => retryDelaySeconds(n, cfg, () => 0))).toEqual([15, 30, 60, 120]);
    expect(retryDelaySeconds(10, cfg, () => 1)).toBe(600);
  });

  it("a failed try goes back in the queue after the wait, and the job finishes when the next try works", async () => {
    failuresLeft.set("receipt", 2);
    const job = await enqueueJob(db, { kind: "test.flaky", payload: { note: "receipt" } }, T0);
    expect((await run(T0)).retried).toBe(1);
    const first = await row(job.id);
    expect(first).toMatchObject({ status: "queued", attempts: 1, lastError: "Error: the email provider answered 503" });
    // random() = 0.5 → three quarters of 30 seconds.
    expect(first.runAfter.getTime() - T0.getTime()).toBe(23_000);
    expect((await run(new Date(T0.getTime() + 10_000))).retried).toBe(0); // not due yet
    expect((await run(first.runAfter)).retried).toBe(1);
    const second = await row(job.id);
    expect(second.runAfter.getTime() - first.runAfter.getTime()).toBe(45_000); // doubled
    expect((await run(second.runAfter)).done).toBe(1);
    expect(await row(job.id)).toMatchObject({ status: "done", attempts: 3 });
    expect(ran).toEqual(["receipt"]);
  });

  it("a run that stopped part-way (its lease passed) is taken again", async () => {
    const job = await enqueueJob(db, { kind: "test.record", payload: { note: "lost" } }, T0);
    await db.update(jobs).set({ status: "running", attempts: 1, lockedUntil: new Date(T0.getTime() + 60_000) }).where(eq(jobs.id, job.id)).run();
    expect((await run(T0)).done).toBe(0);
    expect((await run(new Date(T0.getTime() + 61_000))).done).toBe(1);
    expect(await row(job.id)).toMatchObject({ status: "done", attempts: 2 });
  });

  it("two runs at once never run the same job twice", async () => {
    for (let i = 0; i < 6; i++) await enqueueJob(db, { kind: "test.record", payload: { note: `n${i}` } }, T0);
    await Promise.all([run(T0), run(T0), run(T0)]);
    expect([...ran].sort()).toEqual(["n0", "n1", "n2", "n3", "n4", "n5"]);
  });
});

describe("a failing job never fails the request (R0849, R0850)", () => {
  it("the request gets its answer; the failure is the queue's, tried again later", async () => {
    failuresLeft.set("receipt", 1);
    const job = await submitJob(db, { kind: "test.flaky", payload: { note: "receipt" } }, { now: T0, config: ON });
    expect(job.status).toBe("queued");
    const report = await run(T0);
    expect(report).toMatchObject({ done: 0, retried: 1 });
  });
});

describe("logs and alerts (R0851)", () => {
  it("every failed try is logged; the last one is an error record", async () => {
    failuresLeft.set("x", 99);
    const cfg: JobsConfig = { ...ON, maxAttempts: 2, retryBaseSeconds: 1, retryMaxSeconds: 1 };
    const job = await enqueueJob(db, { kind: "test.flaky", payload: { note: "x" } }, T0, cfg);
    await run(T0, cfg);
    await run(new Date(T0.getTime() + 5_000), cfg);
    expect(await row(job.id)).toMatchObject({ status: "failed", attempts: 2 });
    const failed = logged.events.filter((e) => e.event === "job.failed");
    expect(failed.map((e) => [e.level, e.fields?.attempt, e.fields?.final])).toEqual([
      ["warn", 1, false],
      ["error", 2, true],
    ]);
    expect(logged.errors.map((e) => e.context?.kind)).toEqual(["job_failed"]);
  });

  it("a permanent failure fails the job at once", async () => {
    const job = await enqueueJob(db, { kind: "test.broken", payload: { note: "y" } }, T0);
    expect((await run(T0)).failed).toBe(1);
    expect(await row(job.id)).toMatchObject({ status: "failed", attempts: 1 });
  });

  it("when failures in the window reach the limit: the spike alert, and /api/health's jobs check fails", async () => {
    const cfg: JobsConfig = { ...ON, failureSpike: { windowMinutes: 60, threshold: 3 } };
    expect(await jobsHealth(db, T0, cfg)).toEqual({ ok: true, detail: "background jobs running" });
    for (let i = 0; i < 3; i++) await enqueueJob(db, { kind: "test.broken", payload: { note: `b${i}` } }, T0);
    const report = await run(T0, cfg);
    expect(report).toMatchObject({ failed: 3, spike: true });
    expect(logged.errors.filter((e) => e.context?.kind === "job_failure_spike")).toHaveLength(1);
    expect(logged.events.some((e) => e.event === "jobs.failure_spike")).toBe(true);
    expect(await jobsHealth(db, T0, cfg)).toEqual({ ok: false, detail: "background jobs failing" });
    // An hour later the window has passed.
    expect((await jobsHealth(db, new Date(T0.getTime() + 61 * 60_000), cfg))?.ok).toBe(true);
  });

  it("a job left waiting more than a day past its time fails the check (nothing runs the queue)", async () => {
    await enqueueJob(db, { kind: "test.record", payload: { note: "z" } }, T0);
    expect((await jobsHealth(db, new Date(T0.getTime() + 25 * 3_600_000), ON))?.ok).toBe(true);
    expect(await jobsHealth(db, new Date(T0.getTime() + 27 * 3_600_000), ON)).toEqual({ ok: false, detail: "background jobs not running" });
    expect(await jobsHealth(db, T0, { ...ON, enabled: false })).toBeNull();
  });
});

describe("spreads out expensive work (R1214, R1335, R1336)", () => {
  it("at most `concurrency` jobs of a kind run at once; the rest wait for the next run", async () => {
    for (let i = 0; i < 3; i++) await enqueueJob(db, { kind: "test.one-at-a-time", payload: { note: `ai${i}` } }, T0);
    // One is already running on another server.
    const other = await enqueueJob(db, { kind: "test.one-at-a-time", payload: { note: "elsewhere" } }, T0);
    await db.update(jobs).set({ status: "running", attempts: 1, lockedUntil: new Date(T0.getTime() + 60_000) }).where(eq(jobs.id, other.id)).run();
    expect(await run(T0)).toMatchObject({ done: 0, skipped: 3 });
    await db.update(jobs).set({ status: "done" }).where(eq(jobs.id, other.id)).run();
    expect(await run(T0)).toMatchObject({ done: 3 });
  });

  it("one run takes at most a batch, oldest first", async () => {
    const cfg: JobsConfig = { ...ON, batchSize: 2 };
    for (let i = 0; i < 5; i++) await enqueueJob(db, { kind: "test.record", payload: { note: `b${i}` } }, T0);
    await run(T0, cfg);
    expect(ran).toEqual(["b0", "b1"]);
    await run(T0, cfg);
    await run(T0, cfg);
    expect(ran).toEqual(["b0", "b1", "b2", "b3", "b4"]);
  });
});

describe("done notice (R1133: 'they get a notification when it's done')", () => {
  it("emails the person when a job they asked to be told about is done, once", async () => {
    const user = await createUser(db, { email: "owner@example.com", passwordHash: "x" });
    const job = await submitJob(db, { kind: "test.export", payload: { note: "e" }, userId: user.id, notify: true }, { now: T0, config: ON });
    expect((await jobForAccount(db, user.id, job.id))?.status).toBe("queued");
    await run(T0);
    // The notice is itself a queued email; the next run sends it.
    await runDueJobs(db, { config: ON });
    const mails = getCapturedEmails();
    expect(mails.map((m) => [m.to, m.template, m.subject])).toEqual([["owner@example.com", "job-done", "Your export is ready"]]);
    expect(mails[0].text).toContain("https://app.example.com/dashboard");
    // Run the same job's notice again: the key stops a second email.
    await runDueJobs(db, { config: ON });
    expect(getCapturedEmails()).toHaveLength(1);
  });

  it("only the account the job works for can read it", async () => {
    const job = await enqueueJob(db, { kind: "test.record", payload: { note: "p" }, userId: "u1" }, T0);
    expect(await jobForAccount(db, "u1", job.id)).toMatchObject({ id: job.id, ownerId: "u1" });
    expect(await jobForAccount(db, "u2", job.id)).toBeNull();
  });
});

describe("payloads are sealed at rest", () => {
  it("the stored payload does not hold the text, opens only for its own job, and refuses a change", async () => {
    const job = await enqueueJob(db, { kind: "test.record", payload: { note: "https://app.example.com/reset-password?token=secret-token" } }, T0);
    const stored = (await row(job.id)).payload;
    expect(stored).not.toContain("secret-token");
    expect(await jobPayload(db, job.id)).toEqual({ note: "https://app.example.com/reset-password?token=secret-token" });
    expect(() => openPayload(crypto.randomUUID(), stored)).toThrow();
    const altered = JSON.parse(stored) as { ciphertext: string };
    altered.ciphertext = Buffer.from("tampered").toString("base64");
    expect(() => openPayload(job.id, JSON.stringify(altered))).toThrow();
    expect(() => openPayload(job.id, '{"note":"plain"}')).toThrow(/not a sealed payload/);
    expect(openPayload("id-1", sealPayload("id-1", { a: 1 }))).toEqual({ a: 1 });
  });
});
