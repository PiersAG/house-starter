// @vitest-environment node
//
// Client payments end to end against a simulated Stripe and real local databases
// (app-business-core issue 401; billing-gap-fill-spec WP2–WP3): connecting the owner's
// payout account, raising a request, the manual payment link, the client's pay page,
// and the Connect notices that settle a request with Stripe's fee shown.

import { beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";
import { paymentEvents, paymentLinks } from "@/lib/schema";
import {
  accountState,
  makeLink,
  openPayLink,
  PAGE_CLOSE_SLACK_MS,
  PaymentsRefusal,
  raiseRequest,
  refreshAccount,
  startConnect,
} from "@/lib/payments/service";
import { getPaymentAccount, saveAccountFlags } from "@/lib/payments/accounts";
import { getRequest, listRequests } from "@/lib/payments/requests";
import { handleConnectEvent, type ConnectEvent } from "@/lib/payments/webhook";
import { hashToken } from "@/lib/payments/links";
import { FakeStripe } from "./payments-fake-stripe";

const ORIGIN = "https://app.example.com";
const APP = "app_test";
const ACTIVE = { chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true, disabledReason: null };

let catalog: AppDatabase;
let tenants: Record<string, AppDatabase>;
let stripe: FakeStripe;
let reports: string[];

async function db(role: "catalog" | "tenant"): Promise<AppDatabase> {
  const client = createMigrationDatabase(":memory:");
  await runMigrations(client, { role });
  return drizzle(client) as AppDatabase;
}

beforeEach(async () => {
  catalog = await db("catalog");
  tenants = { t_a: await db("tenant"), t_b: await db("tenant") };
  stripe = new FakeStripe();
  reports = [];
});

const base = (tenantId = "t_a") => ({ catalog, stripe, tenantId, appId: APP, origin: ORIGIN });
const openTenant = async (id: string) => tenants[id];
const deps = () => ({ catalog, openTenant, stripe, report: async (m: string) => void reports.push(m) });

async function connected(tenantId = "t_a"): Promise<string> {
  await startConnect({ ...base(tenantId), email: "owner@example.com" });
  const acct = (await getPaymentAccount(catalog, tenantId))!.stripeAccountId;
  await saveAccountFlags(catalog, acct, ACTIVE);
  return acct;
}

const INPUT = { clientName: "Sam O'Brien", clientEmail: "Sam@Example.com", description: "Puppy class", amount: "25.00", interval: "none", linkedRef: "" };

async function raised(tenantId = "t_a", input = INPUT): Promise<string> {
  return raiseRequest({ ...base(tenantId), tenant: tenants[tenantId], currency: "GBP", input });
}

/** The owner makes a link and the client opens it: the request's current page id. */
async function opened(id: string, tenantId = "t_a"): Promise<string> {
  const token = (await makeLink({ ...base(tenantId), tenant: tenants[tenantId], requestId: id, enabled: true })).split("/").pop()!;
  await openPayLink({ catalog, stripe, openTenant, paymentMethods: async () => ["card"], token, origin: ORIGIN, appId: APP });
  return (await getRequest(tenants[tenantId], id))!.checkoutSessionId!;
}

function event(over: Partial<ConnectEvent> & { data: ConnectEvent["data"] }): ConnectEvent {
  return { id: `evt_${Math.random().toString(36).slice(2)}`, type: "checkout.session.completed", created: 1_765_000_000, account: null, ...over };
}

describe("connecting the payout account (W2.1, W2.2)", () => {
  it("starts not connected, makes one Standard account, and hands back Stripe's sign-up page", async () => {
    expect(await accountState(catalog, "t_a")).toBe("not_connected");
    const url = await startConnect({ ...base(), email: "owner@example.com" });
    expect(url).toMatch(/^https:\/\/connect\.stripe\.test\/setup\/acct_test_/);
    expect(await accountState(catalog, "t_a")).toBe("onboarding_incomplete");
    const [made] = stripe.named("createAccount");
    expect(made.input).toEqual({ email: "owner@example.com", metadata: { app_id: APP, tenant_id: "t_a" } });
    const [link] = stripe.named("onboardingLink");
    expect(link.input).toEqual({ refreshUrl: `${ORIGIN}/api/payments/connect/refresh`, returnUrl: `${ORIGIN}/api/payments/connect/return` });
    // Resuming reuses the same account.
    await startConnect({ ...base(), email: "owner@example.com" });
    expect(stripe.named("createAccount")).toHaveLength(1);
    expect(stripe.named("onboardingLink").map((c) => c.account)).toEqual([link.account, link.account]);
  });

  it("reads the account's flags on return: incomplete, then active, then restricted", async () => {
    await startConnect({ ...base(), email: null });
    expect(await refreshAccount(base())).toBe("onboarding_incomplete");
    stripe.flags = ACTIVE;
    expect(await refreshAccount(base())).toBe("active");
    expect(await accountState(catalog, "t_a")).toBe("active");
    stripe.flags = { ...ACTIVE, payoutsEnabled: false, disabledReason: "requirements.past_due" };
    expect(await refreshAccount(base())).toBe("restricted");
  });

  it("refuses to start again once active", async () => {
    await connected();
    await expect(startConnect({ ...base(), email: null })).rejects.toBeInstanceOf(PaymentsRefusal);
  });
});

describe("payment requests (W3.1)", () => {
  it("are refused until the payout account is active", async () => {
    await expect(raised()).rejects.toThrow(/Connect your payout account/);
    await startConnect({ ...base(), email: null });
    await expect(raised()).rejects.toThrow(/Connect your payout account/);
    expect(await listRequests(tenants.t_a)).toEqual([]);
  });

  it("are stored as due items with their own Stripe price on the owner's account", async () => {
    const acct = await connected();
    const id = await raised();
    const r = (await getRequest(tenants.t_a, id))!;
    expect(r).toMatchObject({ status: "due", amount: 2500, currency: "GBP", clientName: "Sam O'Brien", clientEmail: "sam@example.com", recurringInterval: null, linkedRef: null });
    const [price] = stripe.named("createPrice");
    expect(price.account).toBe(acct);
    expect(price.input).toEqual({ description: "Puppy class", amount: 2500, currency: "GBP", interval: null, metadata: { app_id: APP, request_id: id } });
    expect(r.stripePriceId).toMatch(/^price_test_/);
  });

  it("refuse what is not a plain amount, a name, or a known repeat", async () => {
    await connected();
    for (const amount of ["", "abc", "0.50", "12.345", "-5", "100000.00", "1e3"]) {
      await expect(raised("t_a", { ...INPUT, amount })).rejects.toBeInstanceOf(PaymentsRefusal);
    }
    await expect(raised("t_a", { ...INPUT, clientName: "  " })).rejects.toThrow(/client's name/);
    await expect(raised("t_a", { ...INPUT, clientEmail: "not-an-email" })).rejects.toThrow(/email/);
    await expect(raised("t_a", { ...INPUT, interval: "daily" })).rejects.toThrow(/repeats/);
    expect(stripe.named("createPrice")).toHaveLength(0);
  });

  it("a request whose price Stripe refuses is not left on the board", async () => {
    await connected();
    stripe.failNext = "createPrice";
    await expect(raised()).rejects.toThrow(/simulated Stripe failure/);
    expect(await listRequests(tenants.t_a)).toEqual([]);
  });

  it("a recurring request's price repeats at the owner's chosen interval", async () => {
    await connected();
    await raised("t_a", { ...INPUT, interval: "month" });
    expect((stripe.named("createPrice")[0].input as { interval: string }).interval).toBe("month");
  });
});

describe("payment links and the client's pay page (W3.2, W3.3)", () => {
  it("a link is made only by the owner's act, while links are switched on, for a due request", async () => {
    await connected();
    const id = await raised();
    await expect(makeLink({ ...base(), tenant: tenants.t_a, requestId: id, enabled: false })).rejects.toThrow(/switched off/);
    const url = await makeLink({ ...base(), tenant: tenants.t_a, requestId: id, enabled: true });
    expect(url).toMatch(new RegExp(`^${ORIGIN}/api/payments/pay/[A-Za-z0-9_-]{43}$`));
    // Only the token's hash is stored.
    const token = url.split("/").pop()!;
    const rows = await catalog.select().from(paymentLinks).all();
    expect(rows).toEqual([expect.objectContaining({ tokenHash: hashToken(token), tenantId: "t_a", requestId: id })]);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect((await getRequest(tenants.t_a, id))!.linkIssuedAt).toBeInstanceOf(Date);
    await expect(makeLink({ ...base(), tenant: tenants.t_a, requestId: crypto.randomUUID(), enabled: true })).rejects.toThrow(/does not exist/);
  });

  it("the link opens Stripe's page on the owner's account with the request's price — no raw amount, no fee to the factory", async () => {
    const acct = await connected();
    const id = await raised();
    const url = await makeLink({ ...base(), tenant: tenants.t_a, requestId: id, enabled: true });
    const token = url.split("/").pop()!;
    const out = await openPayLink({ catalog, stripe, openTenant, paymentMethods: async () => ["card"], token, origin: ORIGIN, appId: APP });
    expect(out).toEqual({ kind: "checkout", url: expect.stringMatching(/^https:\/\/checkout\.stripe\.test\//) });
    const [c] = stripe.named("createCheckout");
    expect(c.account).toBe(acct);
    expect(c.input).toEqual({
      priceId: (await getRequest(tenants.t_a, id))!.stripePriceId,
      recurring: false,
      paymentMethods: ["card"],
      successUrl: `${url}?result=done`,
      cancelUrl: `${url}?result=cancelled`,
      metadata: { app_id: APP, tenant_id: "t_a", request_id: id },
      customerEmail: "sam@example.com",
    });
    expect(JSON.stringify(c.input)).not.toMatch(/amount|application_fee/);
    expect((await getRequest(tenants.t_a, id))!.checkoutSessionId).toMatch(/^cs_test_/);
  });

  it("an unknown or malformed token finds nothing; a paid request says so; a paused account takes nothing", async () => {
    const acct = await connected();
    const id = await raised();
    const pay = (token: string) => openPayLink({ catalog, stripe, openTenant, paymentMethods: async () => ["card"], token, origin: ORIGIN, appId: APP });
    expect(await pay("A".repeat(43))).toEqual({ kind: "not_found" });
    expect(await pay("../../etc")).toEqual({ kind: "not_found" });
    const token = (await makeLink({ ...base(), tenant: tenants.t_a, requestId: id, enabled: true })).split("/").pop()!;
    await saveAccountFlags(catalog, acct, { ...ACTIVE, chargesEnabled: false });
    expect(await pay(token)).toEqual({ kind: "unavailable" });
    await saveAccountFlags(catalog, acct, ACTIVE);
    const cs = await opened(id);
    await handleConnectEvent(deps(), event({ account: acct, data: { object: { id: cs, payment_status: "paid", payment_intent: "pi_1", metadata: { tenant_id: "t_a", request_id: id } } } }));
    expect(await pay(token)).toEqual({ kind: "paid" });
    expect(stripe.named("createCheckout")).toHaveLength(1);
  });

  it("a link opens only its own workspace's request", async () => {
    await connected("t_a");
    await connected("t_b");
    const a = await raised("t_a");
    await raised("t_b", { ...INPUT, clientName: "Other business's client" });
    const token = (await makeLink({ ...base("t_a"), tenant: tenants.t_a, requestId: a, enabled: true })).split("/").pop()!;
    await openPayLink({ catalog, stripe, openTenant, paymentMethods: async () => ["card"], token, origin: ORIGIN, appId: APP });
    expect((stripe.named("createCheckout")[0].input as { metadata: { tenant_id: string; request_id: string } }).metadata).toMatchObject({ tenant_id: "t_a", request_id: a });
  });
});

describe("Connect notices (W2.1, W3.2)", () => {
  it("account.updated stores the account's flags", async () => {
    await startConnect({ ...base(), email: null });
    const acct = (await getPaymentAccount(catalog, "t_a"))!.stripeAccountId;
    const out = await handleConnectEvent(deps(), event({ type: "account.updated", account: acct, data: { object: { id: acct, charges_enabled: true, payouts_enabled: true, details_submitted: true } } }));
    expect(out).toBe("applied");
    expect(await accountState(catalog, "t_a")).toBe("active");
  });

  it("checkout.session.completed settles the request once, with Stripe's gross, fee and net", async () => {
    const acct = await connected();
    const id = await raised();
    const e = event({ account: acct, data: { object: { id: await opened(id), payment_status: "paid", payment_intent: "pi_9", metadata: { tenant_id: "t_a", request_id: id } } } });
    expect(await handleConnectEvent(deps(), e)).toBe("applied");
    expect(await handleConnectEvent(deps(), e)).toBe("duplicate");
    const r = (await getRequest(tenants.t_a, id))!;
    expect(r).toMatchObject({ status: "paid", paymentIntentId: "pi_9", fee: 58, net: 2442 });
    expect(r.paidAt).toEqual(new Date(e.created * 1000));
    expect(stripe.named("paymentBreakdown")).toEqual([{ name: "paymentBreakdown", account: acct, input: "pi_9" }]);
    expect(await catalog.select().from(paymentEvents).all()).toEqual([expect.objectContaining({ id: e.id, status: "done" })]);
  });

  it("a payment still clearing does not settle", async () => {
    const acct = await connected();
    const id = await raised();
    await handleConnectEvent(deps(), event({ account: acct, data: { object: { payment_status: "unpaid", metadata: { tenant_id: "t_a", request_id: id } } } }));
    expect((await getRequest(tenants.t_a, id))!.status).toBe("due");
  });

  it("a failure releases the claim, so Stripe's retry applies it", async () => {
    const acct = await connected();
    const id = await raised();
    const e = event({ account: acct, data: { object: { id: await opened(id), payment_status: "paid", payment_intent: "pi_9", metadata: { tenant_id: "t_a", request_id: id } } } });
    stripe.failNext = "paymentBreakdown";
    await expect(handleConnectEvent(deps(), e)).rejects.toThrow(/simulated/);
    expect(await catalog.select().from(paymentEvents).all()).toEqual([]);
    expect(await handleConnectEvent(deps(), e)).toBe("applied");
    expect((await getRequest(tenants.t_a, id))!.status).toBe("paid");
  });

  it("a notice whose metadata names another workspace than its account's changes nothing", async () => {
    const acctA = await connected("t_a");
    await connected("t_b");
    const b = await raised("t_b");
    const out = await handleConnectEvent(deps(), event({ account: acctA, data: { object: { payment_status: "paid", payment_intent: "pi_x", metadata: { tenant_id: "t_b", request_id: b } } } }));
    expect(out).toBe("ignored");
    expect((await getRequest(tenants.t_b, b))!.status).toBe("due");
    expect(reports).toEqual([expect.stringMatching(/another workspace/)]);
  });

  it("a notice for an account this app did not make is ignored and reported", async () => {
    const out = await handleConnectEvent(deps(), event({ type: "account.updated", account: "acct_unknown", data: { object: { id: "acct_unknown" } } }));
    expect(out).toBe("ignored");
    expect(reports).toEqual([expect.stringMatching(/did not make/)]);
  });

  it("other notice types are ignored without a claim", async () => {
    expect(await handleConnectEvent(deps(), event({ type: "charge.refunded", account: "acct_x", data: { object: {} } }))).toBe("ignored");
    expect(await catalog.select().from(paymentEvents).all()).toEqual([]);
  });

  it("a recurring request: the first payment settles it, each later one is its own paid row, each invoice once", async () => {
    const acct = await connected();
    const id = await raised("t_a", { ...INPUT, interval: "week" });
    const sub = { subscription_details: { subscription: "sub_1", metadata: { tenant_id: "t_a", request_id: id } } };
    await handleConnectEvent(deps(), event({ account: acct, data: { object: { id: await opened(id), payment_status: "paid", subscription: "sub_1", invoice: "in_1", metadata: { tenant_id: "t_a", request_id: id } } } }));
    let r = (await getRequest(tenants.t_a, id))!;
    expect(r).toMatchObject({ status: "paid", stripeSubscriptionId: "sub_1", stripeInvoiceId: "in_1", paymentIntentId: "pi_invoice_1", fee: 58 });
    // The first invoice's own notice adds nothing.
    expect(await handleConnectEvent(deps(), event({ type: "invoice.paid", account: acct, data: { object: { id: "in_1", amount_paid: 2500, parent: sub } } }))).toBe("duplicate");
    // A week later.
    const later = event({ type: "invoice.paid", account: acct, data: { object: { id: "in_2", amount_paid: 2500, parent: sub } } });
    expect(await handleConnectEvent(deps(), later)).toBe("applied");
    expect(await handleConnectEvent(deps(), { ...later, id: "evt_redelivered_with_new_id" })).toBe("duplicate");
    const rows = await listRequests(tenants.t_a);
    expect(rows).toHaveLength(2);
    const repeat = rows.find((x) => x.id !== id)!;
    expect(repeat).toMatchObject({ status: "paid", repeatOf: id, stripeInvoiceId: "in_2", amount: 2500, fee: 58, net: 2442 });
    r = (await getRequest(tenants.t_a, id))!;
    expect(r.stripeInvoiceId).toBe("in_1");
  });

  it("a recurring request's first invoice arriving before the checkout notice settles it once", async () => {
    const acct = await connected();
    const id = await raised("t_a", { ...INPUT, interval: "month" });
    const sub = { subscription_details: { subscription: "sub_2", metadata: { tenant_id: "t_a", request_id: id } } };
    const cs = await opened(id);
    await handleConnectEvent(deps(), event({ type: "invoice.paid", account: acct, data: { object: { id: "in_9", amount_paid: 2500, parent: sub } } }));
    await handleConnectEvent(deps(), event({ account: acct, data: { object: { id: cs, payment_status: "paid", subscription: "sub_2", invoice: "in_9", metadata: { tenant_id: "t_a", request_id: id } } } }));
    const rows = await listRequests(tenants.t_a);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "paid", stripeSubscriptionId: "sub_2", stripeInvoiceId: "in_9" });
  });
});

// The #401 review's two must-fix faults: a client could be given two payment pages for one
// request and pay both, and a second payment was written over the first.
describe("one payment page per request, and a second payment never hidden (#401 review)", () => {
  const T0 = new Date("2026-12-10T12:00:00Z");
  const payAt = (token: string, at: Date) =>
    openPayLink({ catalog, stripe, openTenant, paymentMethods: async () => ["card"], token, origin: ORIGIN, appId: APP, now: () => at });
  const tokenFor = async (id: string) =>
    (await makeLink({ ...base(), tenant: tenants.t_a, requestId: id, enabled: true })).split("/").pop()!;

  it("opening the link again (two tabs, a refresh, a new link) sends the client to the same page", async () => {
    await connected();
    const id = await raised();
    const token = await tokenFor(id);
    const first = await payAt(token, T0);
    expect(await payAt(token, new Date(T0.getTime() + 60_000))).toEqual(first);
    expect(await payAt(await tokenFor(id), new Date(T0.getTime() + 120_000))).toEqual(first);
    expect(stripe.named("createCheckout")).toHaveLength(1);
    expect((await getRequest(tenants.t_a, id))!).toMatchObject({ checkoutUrl: (first as { url: string }).url, checkoutExpiresAt: stripe.checkoutExpiresAt });
  });

  it("a new page is made only once Stripe has closed the old one, and a payment from the old one is reported, not recorded", async () => {
    const acct = await connected();
    const id = await raised();
    const token = await tokenFor(id);
    await payAt(token, T0);
    const old = (await getRequest(tenants.t_a, id))!.checkoutSessionId!;
    // Still within the clock slack after Stripe's closing time: the same page.
    expect(await payAt(token, new Date(stripe.checkoutExpiresAt.getTime() + PAGE_CLOSE_SLACK_MS - 1000))).toMatchObject({ kind: "checkout" });
    expect(stripe.named("createCheckout")).toHaveLength(1);
    stripe.checkoutExpiresAt = new Date(stripe.checkoutExpiresAt.getTime() + 86_400_000);
    const next = await payAt(token, new Date(T0.getTime() + 2 * 86_400_000 - 3_600_000));
    expect(stripe.named("createCheckout")).toHaveLength(2);
    const current = (await getRequest(tenants.t_a, id))!.checkoutSessionId!;
    expect(current).not.toBe(old);
    expect(next).toEqual({ kind: "checkout", url: `https://checkout.stripe.test/c/${current}` });
    const fromOld = event({ account: acct, data: { object: { id: old, payment_status: "paid", payment_intent: "pi_old", metadata: { tenant_id: "t_a", request_id: id } } } });
    expect(await handleConnectEvent(deps(), fromOld)).toBe("ignored");
    expect((await getRequest(tenants.t_a, id))!).toMatchObject({ status: "due", paymentIntentId: null });
    expect(reports).toEqual([expect.stringMatching(/not its request's current one/)]);
  });

  it("two openings at the same moment are both sent to the one page that was recorded", async () => {
    await connected();
    const id = await raised();
    const token = await tokenFor(id);
    let inner: Awaited<ReturnType<typeof payAt>> | null = null;
    stripe.duringCheckout = async () => {
      inner = await payAt(token, T0);
    };
    const outer = await payAt(token, T0);
    expect(stripe.named("createCheckout")).toHaveLength(2);
    const r = (await getRequest(tenants.t_a, id))!;
    expect(inner).toEqual({ kind: "checkout", url: r.checkoutUrl });
    expect(outer).toEqual(inner);
  });

  it("a second payment of a request already paid is reported and never written over the first", async () => {
    const acct = await connected();
    const id = await raised();
    const cs = await opened(id);
    const pay = (pi: string) => event({ account: acct, data: { object: { id: cs, payment_status: "paid", payment_intent: pi, metadata: { tenant_id: "t_a", request_id: id } } } });
    expect(await handleConnectEvent(deps(), pay("pi_first"))).toBe("applied");
    stripe.breakdown = { gross: 2500, fee: 99, net: 2401 };
    expect(await handleConnectEvent(deps(), pay("pi_second"))).toBe("ignored");
    expect((await getRequest(tenants.t_a, id))!).toMatchObject({ status: "paid", paymentIntentId: "pi_first", fee: 58, net: 2442 });
    expect(reports).toEqual([expect.stringMatching(/second Connect payment/)]);
  });

  it("a repeating payment from another subscription than the request's is reported, not recorded", async () => {
    const acct = await connected();
    const id = await raised("t_a", { ...INPUT, interval: "week" });
    const cs = await opened(id);
    await handleConnectEvent(deps(), event({ account: acct, data: { object: { id: cs, payment_status: "paid", subscription: "sub_1", invoice: "in_1", metadata: { tenant_id: "t_a", request_id: id } } } }));
    const other = { subscription_details: { subscription: "sub_other", metadata: { tenant_id: "t_a", request_id: id } } };
    expect(await handleConnectEvent(deps(), event({ type: "invoice.paid", account: acct, data: { object: { id: "in_x", amount_paid: 2500, parent: other } } }))).toBe("ignored");
    expect(await listRequests(tenants.t_a)).toHaveLength(1);
    expect((await getRequest(tenants.t_a, id))!).toMatchObject({ stripeSubscriptionId: "sub_1", stripeInvoiceId: "in_1" });
    expect(reports).toEqual([expect.stringMatching(/another subscription/)]);
  });
});
