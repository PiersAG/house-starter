// @vitest-environment node
//
// Each account's region and time zone (app-business-core issue 522, step 3; Matt Murphy #122).
// The ticket's second acceptance test: an email held for 09:00 on the person's own clock is
// queued for 09:00 where they are — 14:00 UTC for New York in winter, 13:00 UTC in summer,
// 22:00 UTC the day before for Sydney — and, when it is sent, its dates and amounts are
// written their way. Also: storing the zone (from the browser, or chosen on /account), never
// overwriting a choice, and refusing anything the app does not offer.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import type { Client } from "@libsql/client";
import { eq } from "drizzle-orm";

vi.mock("@/config/jobs", async (importOriginal) => {
  const real = (await importOriginal()) as typeof import("@/config/jobs");
  // Held emails need the queue on; this file runs the same in both legs of the jobs matrix.
  return { ...real, jobsConfig: { ...real.jobsConfig, enabled: true } };
});

import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";
import { jobs, users } from "@/lib/schema";
import { queueEmail } from "@/lib/jobs/email";
import { runDueJobs } from "@/lib/jobs/runner";
import { __onScheduleForTests } from "@/lib/jobs/schedule";
import { clearCapturedEmails, getCapturedEmails } from "@/lib/email/send";
import { paymentReceiptTemplate } from "@/lib/email/templates/billing";
import {
  headerLocale,
  mergeLocale,
  pickLocale,
  rememberBrowserLocale,
  saveUserLocale,
  storedLocale,
  userLocaleContext,
} from "@/lib/locale/resolve";

let client: Client;
let db: AppDatabase;

async function addUser(id: string, values: { locale?: string | null; timeZone?: string | null } = {}) {
  await db.insert(users).values({ id, email: `${id}@example.com`, passwordHash: "x", ...values }).run();
}

async function runAfterOf(userId: string): Promise<string> {
  const rows = await db.select({ runAfter: jobs.runAfter }).from(jobs).where(eq(jobs.userId, userId)).all();
  expect(rows).toHaveLength(1);
  return rows[0].runAfter.toISOString();
}

const receipt = { appName: "Pawsome", amount: 2500, currency: "usd", paidAt: "2027-01-15T23:30:00.000Z", invoiceUrl: null };

beforeEach(async () => {
  client = createMigrationDatabase(":memory:");
  await runMigrations(client);
  db = drizzle(client) as AppDatabase;
  process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  __onScheduleForTests(() => undefined);
  clearCapturedEmails();
});

afterEach(() => {
  vi.useRealTimers();
  client.close();
  __onScheduleForTests(null);
});

describe("a reminder at 09:00 on the person's own clock (issue 522 acceptance)", () => {
  it("New York in winter: 14:00 UTC", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-15T12:00:00Z") });
    await addUser("ny", { locale: "en-US", timeZone: "America/New_York" });
    await queueEmail("ny@example.com", paymentReceiptTemplate, receipt, { db, userId: "ny", atLocalTime: "09:00" });
    expect(await runAfterOf("ny")).toBe("2027-01-15T14:00:00.000Z");
  });

  it("New York in summer: 13:00 UTC; and after 09:00 it is tomorrow's", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-07-15T14:00:00Z") });
    await addUser("ny", { timeZone: "America/New_York" });
    await queueEmail("ny@example.com", paymentReceiptTemplate, receipt, { db, userId: "ny", atLocalTime: "09:00" });
    expect(await runAfterOf("ny")).toBe("2027-07-16T13:00:00.000Z");
  });

  it("Sydney: 22:00 UTC the day before", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-15T20:00:00Z") });
    await addUser("syd", { timeZone: "Australia/Sydney" });
    await queueEmail("syd@example.com", paymentReceiptTemplate, receipt, { db, userId: "syd", atLocalTime: "09:00" });
    expect(await runAfterOf("syd")).toBe("2027-01-15T22:00:00.000Z");
  });

  it("no zone stored yet: the app's default (London)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-07-15T05:00:00Z") });
    await addUser("new");
    await queueEmail("new@example.com", paymentReceiptTemplate, receipt, { db, userId: "new", atLocalTime: "09:00" });
    expect(await runAfterOf("new")).toBe("2027-07-15T08:00:00.000Z");
  });

  it("sent at that time, written the person's way", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-15T12:00:00Z") });
    await addUser("ny", { locale: "en-US", timeZone: "America/New_York" });
    await queueEmail("ny@example.com", paymentReceiptTemplate, receipt, { db, userId: "ny", atLocalTime: "09:00" });
    await runDueJobs(db);
    expect(getCapturedEmails()).toHaveLength(0); // not yet: it is 07:00 in New York
    vi.setSystemTime(new Date("2027-01-15T14:00:01Z"));
    await runDueJobs(db);
    const sent = getCapturedEmails();
    expect(sent).toHaveLength(1);
    // 23:30 UTC on 15 January was 18:30 in New York: still the 15th there; $ for an American.
    expect(sent[0].text).toContain("$25.00");
    expect(sent[0].text).not.toContain("US$");
    expect(sent[0].text).toContain("January 15, 2027");
  });

  it("refuses a held email with no account, or with both ways of holding it", async () => {
    await expect(queueEmail("a@example.com", paymentReceiptTemplate, receipt, { db, atLocalTime: "09:00" })).rejects.toThrow(/userId/);
    await expect(
      queueEmail("a@example.com", paymentReceiptTemplate, receipt, { db, userId: "x", atLocalTime: "09:00", delaySeconds: 5 }),
    ).rejects.toThrow(/not both/);
  });
});

describe("storing each account's region and time zone", () => {
  it("the browser's zone and region the first time; never over a choice", async () => {
    await addUser("u1");
    expect(await rememberBrowserLocale(db, "u1", { timeZone: "America/Chicago", locale: "en-US" })).toBe(true);
    expect(await storedLocale(db, "u1")).toEqual({ locale: "en-US", timeZone: "America/Chicago" });
    expect(await rememberBrowserLocale(db, "u1", { timeZone: "Europe/Paris", locale: "en-GB" })).toBe(true);
    expect(await storedLocale(db, "u1")).toEqual({ locale: "en-US", timeZone: "America/Chicago" });
  });

  it("a chosen region is kept when the browser only fills in the zone", async () => {
    await addUser("u2", { locale: "en-AU" });
    await rememberBrowserLocale(db, "u2", { timeZone: "Australia/Perth", locale: "en-US" });
    expect(await storedLocale(db, "u2")).toEqual({ locale: "en-AU", timeZone: "Australia/Perth" });
  });

  it("refuses an unknown zone from the browser", async () => {
    await addUser("u3");
    expect(await rememberBrowserLocale(db, "u3", { timeZone: "Mars/Base", locale: "en-US" })).toBe(false);
    expect(await storedLocale(db, "u3")).toEqual({ locale: null, timeZone: null });
  });

  it("the person's own choice on /account, and only what is offered", async () => {
    await addUser("u4", { locale: "en-GB", timeZone: "Europe/London" });
    expect(await saveUserLocale(db, "u4", { locale: "en-NZ", timeZone: "Pacific/Auckland" })).toEqual({ ok: true });
    expect(await userLocaleContext(db, "u4")).toEqual({ locale: "en-NZ", timeZone: "Pacific/Auckland" });
    expect(await saveUserLocale(db, "u4", { locale: "fr-FR", timeZone: "Europe/Paris" })).toMatchObject({ ok: false });
    expect(await saveUserLocale(db, "u4", { locale: "en-US", timeZone: "Mars/Base" })).toMatchObject({ ok: false });
    expect(await userLocaleContext(db, "u4")).toEqual({ locale: "en-NZ", timeZone: "Pacific/Auckland" });
  });

  it("a stored value no longer usable is ignored; no account means the default", async () => {
    await addUser("u5", { locale: "xx-YY", timeZone: "Gone/Zone" });
    expect(await userLocaleContext(db, "u5")).toEqual({ locale: "en-GB", timeZone: "Europe/London" });
    expect(await userLocaleContext(db, null)).toEqual({ locale: "en-GB", timeZone: "Europe/London" });
    expect(await userLocaleContext(db, "nobody")).toEqual({ locale: "en-GB", timeZone: "Europe/London" });
  });
});

describe("a page's region and zone from the request", () => {
  it("picks the browser's preferred offered region, by weight", () => {
    expect(pickLocale("en-US,en;q=0.9")).toBe("en-US");
    expect(pickLocale("fr-FR, en-AU;q=0.8, en-US;q=0.9")).toBe("en-US");
    expect(pickLocale("en-ca")).toBe("en-CA");
    expect(pickLocale("en")).toBeNull();
    expect(pickLocale("en-US;q=0")).toBeNull();
    expect(pickLocale("")).toBeNull();
    expect(pickLocale(null)).toBeNull();
  });

  it("reads Vercel's zone header, refusing a bad one; stored values win over the request", () => {
    const h = new Headers({ "accept-language": "en-US", "x-vercel-ip-timezone": "America/Denver" });
    expect(headerLocale(h)).toEqual({ locale: "en-US", timeZone: "America/Denver" });
    expect(headerLocale(new Headers({ "x-vercel-ip-timezone": "Nope/Zone" }))).toEqual({ locale: null, timeZone: null });
    expect(mergeLocale({ locale: "en-NZ", timeZone: null }, headerLocale(h))).toEqual({ locale: "en-NZ", timeZone: "America/Denver" });
    expect(mergeLocale(null, undefined)).toEqual({ locale: "en-GB", timeZone: "Europe/London" });
  });
});
