// Client payments against REAL Stripe test mode (app-business-core issue 401;
// billing-gap-fill-spec §3 items 1 and 2; operating contract rule 21: proof runs the
// real thing). Run by CI's "Client payments proof" (ci.yml, started by hand with
// client_payments_proof=true after the change lands), with the template's own Stripe
// test key. Every step goes through the app's own code (lib/payments/), not a copy:
//
//   1. a Connect Standard account is made for an owner, read back (sign-up not yet
//      done, so payment requests stay off) and its Stripe sign-up link made; the
//      account is then deleted again;
//   2. on the test owner that finished Stripe's sign-up (the CEO's one click-through
//      at landing), a payment request gets its product and price on that account,
//      a client payment page opens for it (one-off and repeating), a real card payment
//      is taken on the owner's account, and the app's Connect handler settles the
//      request with Stripe's real fee: gross, fee, net.
//
// Outside that proof run (CLIENT_PAYMENTS_PROOF unset) the suite is skipped: it needs
// Connect switched on and an onboarded test owner, which a pull request's run does not
// have. Inside it, a missing key or a missing owner FAILS, loudly — never a skip.

import { beforeAll, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";

const PROOF = process.env.CLIENT_PAYMENTS_PROOF === "1";
const RAW_KEY = process.env.STRIPE_TEST_SECRET_KEY ?? "";
const say = (line: string) => console.log(`client payments proof: ${line}`);

describe.skipIf(!PROOF)("client payments on real Stripe test mode (#401)", () => {
  let raw: Stripe;
  let calls: typeof import("@/lib/payments/stripe-calls").stripeCalls;

  beforeAll(async () => {
    if (!/^sk_test_/.test(RAW_KEY) || RAW_KEY.includes("ci-") || RAW_KEY.toLowerCase().includes("dummy")) {
      throw new Error("The client payments proof needs the real Stripe test key (STRIPE_TEST_SECRET_KEY); none was given.");
    }
    process.env.STRIPE_SECRET_KEY = RAW_KEY;
    raw = new Stripe(RAW_KEY);
    calls = (await import("@/lib/payments/stripe-calls")).stripeCalls;
  });

  it("makes an owner's Standard account, reads it back as not yet signed up, and makes its sign-up link", async () => {
    const { connectState } = await import("@/lib/payments/account-state");
    const made = await calls.createAccount({ email: null, metadata: { app_id: "house-starter-proof", tenant_id: "proof" } });
    try {
      expect(made.id).toMatch(/^acct_/);
      const flags = await calls.retrieveAccount(made.id);
      expect(connectState(flags)).toBe("onboarding_incomplete");
      const url = await calls.onboardingLink(made.id, {
        refreshUrl: "https://example.com/api/payments/connect/refresh",
        returnUrl: "https://example.com/api/payments/connect/return",
      });
      expect(url).toMatch(/^https:\/\/connect\.stripe\.com\//);
      say(`account created and its sign-up link made (${made.id})`);
    } finally {
      await raw.accounts.del(made.id);
    }
  });

  it("on the signed-up test owner: price, payment page, a real card payment, settled with Stripe's fee", async () => {
    const accounts = await raw.accounts.list({ limit: 100 });
    const owner = accounts.data.find((a) => a.charges_enabled && a.payouts_enabled);
    if (!owner) {
      throw new Error(
        "No connected test owner has finished Stripe's sign-up. At landing, the CEO completes Stripe's " +
          "test sign-up for one test owner (Stripe dashboard, test mode: Connect → Connected accounts).",
      );
    }
    const currency = (owner.default_currency ?? "gbp").toUpperCase();
    const { connectState, flagsFromStripeAccount } = await import("@/lib/payments/account-state");
    expect(connectState(flagsFromStripeAccount(owner))).toBe("active");

    // The owner's app: its databases, its workspace, its payout account.
    const db = async (role: "catalog" | "tenant") => {
      const c = createMigrationDatabase(":memory:");
      await runMigrations(c, { role });
      return drizzle(c) as AppDatabase;
    };
    const catalog = await db("catalog");
    const tenant = await db("tenant");
    const { recordNewAccount, saveAccountFlags } = await import("@/lib/payments/accounts");
    await recordNewAccount(catalog, "proof", owner.id);
    await saveAccountFlags(catalog, owner.id, await calls.retrieveAccount(owner.id));

    const { raiseRequest, makeLink, openPayLink } = await import("@/lib/payments/service");
    const base = { catalog, stripe: calls, tenantId: "proof", appId: "house-starter-proof", origin: "https://example.com" };
    const input = { clientName: "Proof Client", clientEmail: "", description: "Client payments proof", amount: "25.00", interval: "none", linkedRef: "" };
    const id = await raiseRequest({ ...base, tenant, currency, input });
    const link = await makeLink({ ...base, tenant, requestId: id, enabled: true });
    const openIt = () =>
      openPayLink({
        catalog,
        stripe: calls,
        openTenant: async () => tenant,
        paymentMethods: async () => ["card"],
        token: link.split("/").pop()!,
        origin: base.origin,
        appId: base.appId,
      });
    const page = await openIt();
    expect(page.kind).toBe("checkout");
    expect(page.kind === "checkout" && page.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    say(`payment page opened on the owner's account (${owner.id})`);
    // Opening the link again sends the client to the same page, never a second one (#401 review).
    expect(await openIt()).toEqual(page);
    const { getRequest } = await import("@/lib/payments/requests");
    const opened = (await getRequest(tenant, id))!;
    expect(opened.checkoutExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    say("the same payment page reopened on a second opening");

    // A repeating request opens a subscription payment page the same way.
    const monthly = await raiseRequest({ ...base, tenant, currency, input: { ...input, interval: "month" } });
    const mLink = await makeLink({ ...base, tenant, requestId: monthly, enabled: true });
    const mPage = await openPayLink({
      catalog,
      stripe: calls,
      openTenant: async () => tenant,
      paymentMethods: async () => ["card"],
      token: mLink.split("/").pop()!,
      origin: base.origin,
      appId: base.appId,
    });
    expect(mPage.kind).toBe("checkout");
    say("repeating payment page opened");

    // The client pays: a real test card payment on the owner's account, then the notice.
    const pi = await raw.paymentIntents.create(
      {
        amount: 2500,
        currency: currency.toLowerCase(),
        payment_method: "pm_card_visa",
        confirm: true,
        automatic_payment_methods: { enabled: true, allow_redirects: "never" },
        metadata: { tenant_id: "proof", request_id: id },
      },
      { stripeAccount: owner.id },
    );
    expect(pi.status).toBe("succeeded");
    const { handleConnectEvent } = await import("@/lib/payments/webhook");
    const reports: string[] = [];
    const out = await handleConnectEvent(
      { catalog, openTenant: async () => tenant, stripe: calls, report: async (m) => void reports.push(m) },
      {
        id: `evt_proof_${pi.id}`,
        type: "checkout.session.completed",
        account: owner.id,
        created: Math.floor(Date.now() / 1000),
        data: { object: { id: opened.checkoutSessionId, payment_status: "paid", payment_intent: pi.id, metadata: { tenant_id: "proof", request_id: id } } },
      },
    );
    expect(out).toBe("applied");
    expect(reports).toEqual([]);
    const settled = (await getRequest(tenant, id))!;
    expect(settled.status).toBe("paid");
    expect(settled.fee).toBeGreaterThan(0);
    expect(settled.net).toBe(2500 - settled.fee!);
    say(`request settled: gross 2500, Stripe fee ${settled.fee}, net ${settled.net}`);
    say("passed");
  });
});
