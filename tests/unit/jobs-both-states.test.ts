// @vitest-environment node
//
// The background job queue in BOTH states (app-business-core issue 786; capability-model-spec
// R3: every switch tested on and off). Posture-aware: the jobs-matrix CI job runs this file
// with `background_jobs` flipped ON and OFF (scripts/set-flag.mjs), so each leg proves its
// own half.
//
//   ON  → a submitted job is written and returned at once, not run; the sweep refuses a
//         call without the scheduler's secret (401); the job-status route wants a sign-in.
//   OFF → a submitted job runs inside the request, and its failure is the request's; the
//         sweep and the job-status route are absent (404), signed in or not.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import type { Client } from "@libsql/client";

const session = vi.hoisted(() => ({ value: null as null | { user: { id: string; email: string } } }));
vi.mock("@/lib/auth", () => ({ auth: async () => session.value, signOut: async () => undefined }));

import { jobsConfig } from "@/config/jobs";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";
import { submitJob } from "@/lib/jobs/queue";
import { registerJobKind } from "@/lib/jobs/registry";
import { __onScheduleForTests } from "@/lib/jobs/schedule";
import { GET as sweepGET } from "@/app/api/cron/jobs/route";
import { GET as statusGET } from "@/app/api/jobs/[id]/route";

const ON = jobsConfig.enabled;
const ran: string[] = [];
registerJobKind<{ note: string; fail?: boolean }>({
  kind: "test.both-states",
  maxRunSeconds: 5,
  concurrency: 5,
  async run({ note, fail }) {
    if (fail) throw new Error("the outside service failed");
    ran.push(note);
  },
});

let client: Client;
let db: AppDatabase;
const ID = "0b6f7c1e-3c2a-4d5e-8f90-1a2b3c4d5e6f";
const status = () => statusGET(new Request(`https://app.test/api/jobs/${ID}`), { params: Promise.resolve({ id: ID }) });
const sweep = (auth?: string) => sweepGET(new Request("https://app.test/api/cron/jobs", { headers: auth ? { authorization: auth } : {} }));

beforeEach(async () => {
  client = createMigrationDatabase(":memory:");
  await runMigrations(client);
  db = drizzle(client) as AppDatabase;
  process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
  process.env.CRON_SECRET = "test-cron-secret-for-the-sweep";
  ran.length = 0;
  session.value = null;
  __onScheduleForTests(() => undefined);
});

afterEach(() => {
  client.close();
  __onScheduleForTests(null);
  delete process.env.MFA_ENCRYPTION_KEY;
  delete process.env.CRON_SECRET;
});

describe.runIf(ON)("background_jobs ON", () => {
  it("a submitted job is written and its id returned, without running it", async () => {
    const job = await submitJob(db, { kind: "test.both-states", payload: { note: "later" } });
    expect(job).toMatchObject({ status: "queued", ranInline: false });
    expect(ran).toEqual([]);
  });

  it("a job that will fail still answers the request", async () => {
    await expect(submitJob(db, { kind: "test.both-states", payload: { note: "x", fail: true } })).resolves.toMatchObject({ status: "queued" });
  });

  it("the sweep refuses a call without the scheduler's secret", async () => {
    expect((await sweep()).status).toBe(401);
    expect((await sweep("Bearer wrong")).status).toBe(401);
  });

  it("the job-status route wants a sign-in", async () => {
    expect((await status()).status).toBe(401);
  });
});

describe.runIf(!ON)("background_jobs OFF", () => {
  it("a submitted job runs inside the request", async () => {
    const job = await submitJob(db, { kind: "test.both-states", payload: { note: "now" } });
    expect(job).toMatchObject({ status: "done", ranInline: true });
    expect(ran).toEqual(["now"]);
  });

  it("its failure is the request's failure, as before the queue", async () => {
    await expect(submitJob(db, { kind: "test.both-states", payload: { note: "x", fail: true } })).rejects.toThrow(/outside service/);
  });

  it("the sweep and the job-status route are absent, signed in or not", async () => {
    expect((await sweep(`Bearer ${process.env.CRON_SECRET}`)).status).toBe(404);
    expect((await status()).status).toBe(404);
    session.value = { user: { id: "u1", email: "u1@example.com" } };
    expect((await status()).status).toBe(404);
  });
});
