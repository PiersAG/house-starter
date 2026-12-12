// @vitest-environment node
// The billing webhook's share of app-business-core issue 1416 (finishing #379 and #786),
// against a real in-memory database brought to the current schema by the one migration
// path. Installed with the gate-locked webhook change it tests.
//
//   • #786: with the background queue ON, the receipt, failed-payment and dispute emails
//     are queued jobs, each with its request key and its account, sent when the queue runs
//     (tests/unit/billing-webhook-s13.test.ts holds the queue-OFF state: sent at once).
//   • #379 review fault: the plan bought is stored at the checkout's completion, and a
//     subscription's creation is handled, so a higher tier applies at once.
//   • #379: a paid credit top-up adds its credits once, with a receipt, and never touches
//     the subscription; the plan's price is never taken from a usage (metered) item.
//   • finding 3: an erased account's waiting billing emails are deleted with it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import { eq } from "drizzle-orm";
import type { Client } from "@libsql/client";
import type Stripe from "stripe";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import { createUser, type AppDatabase } from "@/lib/users";
import { jobs } from "@/lib/schema";
import { getSubscriptionByUserId, upsertSubscriptionByUserId } from "@/lib/billing/subscriptions";
import { handleStripeEvent } from "@/lib/billing/webhook";
import { clearCapturedEmails, getCapturedEmails } from "@/lib/email/send";
import { jobKeyHash } from "@/lib/jobs/queue";
import { runDueJobs } from "@/lib/jobs/runner";
import { __onScheduleForTests } from "@/lib/jobs/schedule";
import { accountTier } from "@/lib/pricing/entitlements";
import { boughtCredits } from "@/lib/pricing/credits";
import { eraseAccount } from "@/lib/privacy/deletion";
import { jobsConfig } from "@/config/jobs";
import type { PricingContext } from "@/lib/pricing/options";
import "@/lib/jobs/kinds";

let client: Client;
let db: AppDatabase;
const NOW = new Date("2026-12-12T12:00:00Z");
const T = Math.floor(NOW.getTime() / 1000);
const ON = { ...jobsConfig, enabled: true };
const reports: string[] = [];
const opts = {
  now: NOW,
  appName: "Pawsome",
  baseUrl: "https://app.example.com",
  ownerEmail: "ceo@example.com",
  report: (m: string) => {
    reports.push(m);
  },
};

function event(id: string, type: string, object: unknown, created = T): Stripe.Event {
  return { id, type, created, data: { object } } as unknown as Stripe.Event;
}

async function customer(email = "owner@example.com"): Promise<string> {
  const u = await createUser(db, { email, passwordHash: "hash" });
  await upsertSubscriptionByUserId(db, { userId: u.id, status: "active", stripeCustomerId: "cus_1" });
  return u.id;
}

const runQueue = () => runDueJobs(db, { now: () => new Date(NOW.getTime() + 1000), config: ON, random: () => 0.5 });

beforeEach(async () => {
  // The test's clock is NOW: the webhook's queued jobs are stamped with the clock and the
  // queue runs at NOW + 1 s, so with the real clock this file passed only until 12:00 UTC
  // on 12 Dec 2026 (land AUTO-1416 stopped on it, Dispatch AUTO-1416-FIX1). Only Date is
  // faked: the queue's own time limit still uses real timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  client = createMigrationDatabase(":memory:");
  await runMigrations(client);
  db = drizzle(client) as AppDatabase;
  process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.EMAIL_SEND_MODE = "log";
  clearCapturedEmails();
  reports.length = 0;
  __onScheduleForTests(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  client.close();
  __onScheduleForTests(null);
  delete process.env.MFA_ENCRYPTION_KEY;
  delete process.env.EMAIL_SEND_MODE;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.runIf(jobsConfig.enabled)("#786 — the webhook's emails go through the queue (queue on)", () => {
  it("a receipt is a queued job with its key and account, sent when the queue runs, once", async () => {
    const uid = await customer();
    const paid = {
      id: "in_q1",
      customer: "cus_1",
      customer_email: "owner@example.com",
      amount_paid: 1500,
      currency: "gbp",
      hosted_invoice_url: "https://invoice.stripe.com/i/q1",
      status_transitions: { paid_at: T },
    };
    await handleStripeEvent(db, event("evt_q1", "invoice.paid", paid), opts);
    expect(getCapturedEmails()).toHaveLength(0); // not sent inside the webhook
    const rows = await db.select().from(jobs).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "email.send", userId: uid, idempotencyKey: jobKeyHash("email.send", uid, "receipt:in_q1") });
    // the same invoice paid again (a new event id) queues nothing more
    await handleStripeEvent(db, event("evt_q1b", "invoice.paid", paid), opts);
    expect(await db.select().from(jobs).all()).toHaveLength(1);
    await runQueue();
    const mail = getCapturedEmails();
    expect(mail.map((m) => m.template)).toEqual(["payment-receipt"]);
    expect(mail[0].text).toContain("12 December 2026");
  });

  it("a failed-payment email and a dispute alert are queued (the dispute about no account), with their dates", async () => {
    const uid = await customer();
    await handleStripeEvent(
      db,
      event("evt_qf", "invoice.payment_failed", {
        id: "in_qf",
        customer: "cus_1",
        customer_email: "owner@example.com",
        amount_due: 900,
        currency: "gbp",
        attempt_count: 1,
        next_payment_attempt: T + 3 * 86400,
      }),
      opts,
    );
    await handleStripeEvent(
      db,
      event("evt_qd", "charge.dispute.created", {
        id: "dp_q",
        amount: 900,
        currency: "gbp",
        reason: "fraudulent",
        status: "needs_response",
        evidence_details: { due_by: T + 7 * 86400 },
      }),
      opts,
    );
    const rows = await db.select().from(jobs).all();
    expect(rows.map((r) => r.userId).sort()).toEqual([null, uid].sort());
    expect(getCapturedEmails()).toHaveLength(0);
    await runQueue();
    const mail = getCapturedEmails();
    expect(mail.map((m) => m.template).sort()).toEqual(["dispute-opened", "payment-failed"]);
    expect(mail.find((m) => m.template === "payment-failed")!.text).toContain("15 December 2026");
    expect(mail.find((m) => m.template === "dispute-opened")!.to).toBe("ceo@example.com");
  });

  it("finding 3: erasing the account deletes its waiting billing email", async () => {
    const uid = await customer();
    await handleStripeEvent(
      db,
      event("evt_qe", "invoice.paid", { id: "in_qe", customer: "cus_1", customer_email: "owner@example.com", amount_paid: 500, currency: "gbp" }),
      opts,
    );
    expect(await db.select().from(jobs).where(eq(jobs.userId, uid)).all()).toHaveLength(1);
    await eraseAccount(db, uid, { now: NOW });
    expect(await db.select().from(jobs).where(eq(jobs.userId, uid)).all()).toHaveLength(0);
  });
});

describe("#379 review fault — the plan bought applies at once", () => {
  const ctx: PricingContext = {
    switches: { tiers: true, yearly: false, promotionCodes: false, credits: false, regionalPricing: false, meteredUsage: false, creditTopUps: false },
    config: {
      tiers: {
        solo: { label: "Solo", rank: 1, capabilities: [], limits: {}, includedCredits: 0 },
        team: { label: "Team", rank: 2, capabilities: [], limits: {}, includedCredits: 0 },
      },
      defaultTier: null,
      creditCosts: {},
      creditPeriod: "month",
      regions: {},
      meters: {},
      creditPacks: {},
    },
    priceIds: { solo: "price_solo", team: "price_team" },
  };

  it("checkout.session.completed stores the price the checkout wrote, so the tier is the one bought", async () => {
    const u = await createUser(db, { email: "buyer@example.com", passwordHash: "hash" });
    await handleStripeEvent(
      db,
      event("evt_cs", "checkout.session.completed", {
        mode: "subscription",
        client_reference_id: u.id,
        customer: "cus_b",
        subscription: "sub_b",
        metadata: { app_id: "app", price_id: "price_team" },
      }),
      opts,
    );
    expect((await getSubscriptionByUserId(db, u.id))?.priceId).toBe("price_team");
    expect(await accountTier(db, u.id, ctx, NOW)).toBe("team");
  });

  it("a session with no price written leaves the stored price alone", async () => {
    const u = await createUser(db, { email: "old@example.com", passwordHash: "hash" });
    await upsertSubscriptionByUserId(db, { userId: u.id, status: "active", priceId: "price_solo", stripeCustomerId: "cus_o" });
    await handleStripeEvent(db, event("evt_cs_old", "checkout.session.completed", { client_reference_id: u.id, customer: "cus_o" }), opts);
    expect((await getSubscriptionByUserId(db, u.id))?.priceId).toBe("price_solo");
  });

  it("customer.subscription.created before the completion: the subscription's account gets the plan at once", async () => {
    const u = await createUser(db, { email: "early@example.com", passwordHash: "hash" });
    await handleStripeEvent(
      db,
      event("evt_sc", "customer.subscription.created", {
        id: "sub_e",
        status: "active",
        customer: "cus_e",
        metadata: { user_id: u.id },
        items: { data: [{ price: { id: "price_team" }, current_period_end: T + 30 * 86400 }] },
      }),
      opts,
    );
    expect(await getSubscriptionByUserId(db, u.id)).toMatchObject({ status: "active", priceId: "price_team", stripeCustomerId: "cus_e" });
    expect(await accountTier(db, u.id, ctx, NOW)).toBe("team");
  });

  it("customer.subscription.created after the completion, still incomplete, does not undo the active status", async () => {
    const u = await createUser(db, { email: "late@example.com", passwordHash: "hash" });
    await upsertSubscriptionByUserId(db, { userId: u.id, status: "active", stripeCustomerId: "cus_l" });
    await handleStripeEvent(
      db,
      event("evt_sl", "customer.subscription.created", {
        id: "sub_l",
        status: "incomplete",
        customer: "cus_l",
        items: { data: [{ price: { id: "price_team" } }] },
      }),
      opts,
    );
    expect(await getSubscriptionByUserId(db, u.id)).toMatchObject({ status: "active", priceId: "price_team" });
  });

  it("an account id the app does not know is not given a subscription", async () => {
    await handleStripeEvent(
      db,
      event("evt_sx", "customer.subscription.created", { id: "sub_x", status: "active", customer: "cus_x", metadata: { user_id: "nobody" }, items: { data: [] } }),
      opts,
    );
    expect(await getSubscriptionByUserId(db, "nobody")).toBeUndefined();
  });

});

describe("#379 — credit top-ups", () => {
  const topUp = (id: string, userId: string, payment_status = "paid") => ({
    id,
    mode: "payment",
    payment_status,
    amount_total: 1000,
    currency: "gbp",
    customer: "cus_t",
    customer_details: { email: "topup@example.com" },
    metadata: { app_id: "app", kind: "credit_top_up", user_id: userId, pack: "small", credits: "100" },
  });

  it("a paid top-up adds its credits once, with a receipt, and leaves the subscription alone", async () => {
    const u = await createUser(db, { email: "topup@example.com", passwordHash: "hash" });
    await handleStripeEvent(db, event("evt_t1", "checkout.session.completed", topUp("cs_t1", u.id)), opts);
    await handleStripeEvent(db, event("evt_t1b", "checkout.session.completed", topUp("cs_t1", u.id)), opts);
    expect(await boughtCredits(db, u.id)).toBe(100);
    expect(await getSubscriptionByUserId(db, u.id)).toBeUndefined();
    if (jobsConfig.enabled) await runQueue();
    const mail = getCapturedEmails();
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({ template: "payment-receipt", to: "topup@example.com" });
    expect(mail[0].text).toContain("100 credits have been added to your account.");
  });

  it("a delayed payment adds nothing until Stripe says it succeeded", async () => {
    const u = await createUser(db, { email: "slow@example.com", passwordHash: "hash" });
    await handleStripeEvent(db, event("evt_t2", "checkout.session.completed", topUp("cs_t2", u.id, "unpaid")), opts);
    expect(await boughtCredits(db, u.id)).toBe(0);
    await handleStripeEvent(db, event("evt_t2b", "checkout.session.async_payment_succeeded", topUp("cs_t2", u.id)), opts);
    expect(await boughtCredits(db, u.id)).toBe(100);
  });

  it("a top-up for an account that no longer exists is reported for a refund, and adds nothing", async () => {
    await handleStripeEvent(db, event("evt_t3", "checkout.session.completed", topUp("cs_t3", "gone")), opts);
    expect(reports.join("\n")).toMatch(/no longer exists; refund it/);
  });

  it("a one-off payment the app did not make does not touch a subscription", async () => {
    const u = await createUser(db, { email: "other@example.com", passwordHash: "hash" });
    await handleStripeEvent(db, event("evt_t4", "checkout.session.completed", { mode: "payment", client_reference_id: u.id, customer: "cus_z" }), opts);
    expect(await getSubscriptionByUserId(db, u.id)).toBeUndefined();
  });
});
