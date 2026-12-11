// @vitest-environment node
//
// The background job queue's fixed rules (app-business-core issue 786):
//
//   R1211 Matt #277 "if your app needs background jobs … railway … persistent servers": the
//         queue runs inside Vercel's functions, so every job kind must fit inside one
//         function's time limit. A kind that needs longer needs a persistent server — a CEO
//         decision (spec §5) — and fails here first, rather than being cut off in production.
//   The daily sweep is scheduled, and the template's build rules tell the builder to use the
//   queue for slow work (R1132, R1360).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { jobsConfig } from "@/config/jobs";
import { registeredJobKinds } from "@/lib/jobs/registry";
import { emailTemplates } from "@/lib/jobs/email";
import "@/lib/jobs/kinds";

/** Vercel's default function time limit, in seconds. */
const VERCEL_FUNCTION_LIMIT_SECONDS = 60;

describe("background job rules", () => {
  it("every job kind fits inside one function's time limit", () => {
    expect(jobsConfig.maxRunSeconds).toBeLessThan(VERCEL_FUNCTION_LIMIT_SECONDS);
    const kinds = registeredJobKinds().filter((k) => !k.kind.startsWith("test."));
    expect(kinds.map((k) => k.kind)).toContain("email.send");
    for (const k of kinds) {
      expect(k.maxRunSeconds, k.kind).toBeLessThanOrEqual(jobsConfig.maxRunSeconds);
    }
  });

  it("retries are bounded and their waits grow", () => {
    expect(jobsConfig.maxAttempts).toBeGreaterThan(1);
    expect(jobsConfig.retryBaseSeconds).toBeGreaterThan(0);
    expect(jobsConfig.retryMaxSeconds).toBeGreaterThan(jobsConfig.retryBaseSeconds);
    expect(jobsConfig.leaseSeconds).toBeGreaterThan(jobsConfig.maxRunSeconds);
  });

  it("the daily sweep is scheduled", () => {
    const v = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: Array<{ path: string; schedule: string }> };
    expect(v.crons).toContainEqual({ path: "/api/cron/jobs", schedule: expect.stringMatching(/^\S+ \S+ \* \* \*$/) });
  });

  it("every email the queue may send can be found again by its name", () => {
    const templates = emailTemplates();
    for (const [name, t] of Object.entries(templates)) expect(t.name).toBe(name);
    expect(Object.keys(templates)).toEqual(
      expect.arrayContaining(["reset-password", "new-sign-in", "comms-client-notice", "comms-owner-notice", "account-deletion-requested", "job-done"]),
    );
  });

  it("the build rules tell the builder to put slow work on the queue", () => {
    const rules = readFileSync("CLAUDE.md", "utf8");
    expect(rules).toMatch(/# Slow work goes on the background queue/);
    expect(rules).toMatch(/submitJob\(\)/);
    expect(rules).toMatch(/queueEmail\(\)/);
  });
});
