// @vitest-environment node
// Every queued email names the account it is about (app-business-core issue 1416, finding 3
// of the #786 review): a waiting email holds an address and, for some, a sealed private
// link, and the erasure deletes the queue's rows by account (config/personal-data-jobs.ts,
// linkedBy userId). An email queued with no account would wait out the 30-day age rule
// instead. The sign-in alert, the deletion request and the messaging notices now pass it;
// the messaging notices are held by tests/unit/comms-service.test.ts, and the erasure of
// a linked row itself by the queue's own tests.

import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as Array<{ to: string; template: string; options: Record<string, unknown> | undefined }>);

vi.mock("@/lib/jobs/email", () => ({
  queueEmail: vi.fn(async (to: string, template: { name: string }, _data: unknown, options?: Record<string, unknown>) => {
    calls.push({ to, template: template.name, options });
    return { id: "job-1", status: "queued", existing: false, ranInline: false };
  }),
}));

import { sendNewSignInEmail } from "@/lib/session/notify";
import { sendDeletionRequested } from "@/lib/privacy/runtime";

beforeEach(() => {
  calls.length = 0;
});

describe("queued emails name their account", () => {
  it("the new sign-in alert", async () => {
    const data = {
      appName: "App",
      device: "Firefox on Linux",
      country: "FR",
      whenUtc: "2026-12-12 10:00",
      revokeUrl: "https://app.test/sessions/revoke?t=x",
      securityUrl: "https://app.test/account/security",
    };
    expect(await sendNewSignInEmail("a@example.com", data, "user-1")).toBe(true);
    expect(calls).toEqual([{ to: "a@example.com", template: expect.any(String), options: { userId: "user-1" } }]);
  });

  it("the deletion request", async () => {
    await sendDeletionRequested("b@example.com", new Date("2027-01-11T00:00:00Z"), "user-2");
    expect(calls).toHaveLength(1);
    expect(calls[0].options).toEqual({ userId: "user-2" });
  });

  it("the callers pass it: the sign-in hook and the delete-account action", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("lib/session/hooks.ts", "utf8")).toMatch(/\}, userId\);/);
    expect(readFileSync("app/account/privacy/actions.ts", "utf8")).toContain("sendDeletionRequested(email, deletionDueAt, userId)");
  });
});
