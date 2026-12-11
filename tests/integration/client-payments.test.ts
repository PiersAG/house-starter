// Client payments against REAL Stripe test mode (app-business-core issue 401;
// billing-gap-fill-spec §3 items 1 and 2; operating contract rule 21: proof runs the
// real thing). Run by CI's "Client payments proof" (ci.yml, started by hand with
// client_payments_proof=true after the change lands), with the template's own Stripe
// test key. Every step goes through the app's own code (lib/payments/), not a copy:
//
//   1. a Connect Standard account is made for an owner, read back (sign-up not yet
//      done, so payment requests stay off) and its Stripe sign-up link made; the
//      account is then deleted again;
//   2. on the proof's test owner (made through the API with Stripe's test values,
//      tests/integration/proof-owner.ts — no hand sign-up), a payment request gets its product and price on that account,
//      a client payment page opens for it (one-off and repeating), a real card payment
//      is taken on the owner's account, and the app's Connect handler settles the
//      request from Stripe's balance entry: gross, fee, net (fee 0 for this test owner).
//
// Outside that proof run (CLIENT_PAYMENTS_PROOF unset) the proof is skipped: it needs
// Connect switched on, which a pull request's run does not have. Inside it, a missing key or a missing owner FAILS, loudly — never a skip.
//
// The first block below runs on EVERY CI run that has the real test key, pull requests
// included: it makes an owner's account with exactly what the app asks Stripe for
// (lib/payments/account-params.ts), reads it back, makes its sign-up link and deletes
// it. Stripe once changed what it accepts for that call (Accounts v1 refused for a new
// platform, ci.yml run 48648940940) and only the proof after the merge found it; this
// meets such a change on the pull request.

import { beforeAll, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";
import { ensureProofOwner, waitForBreakdown } from "./proof-owner";

const PROOF = process.env.CLIENT_PAYMENTS_PROOF === "1";
const RAW_KEY = process.env.STRIPE_TEST_SECRET_KEY ?? "";
const REAL_KEY = /^sk_test_/.test(RAW_KEY) && !RAW_KEY.includes("ci-") && !RAW_KEY.toLowerCase().includes("dummy");
const say = (line: string) => console.log(`client payments proof: ${line}`);

describe.skipIf(!REAL_KEY)("an owner's payout account on real Stripe test mode, on every run with the key (#401)", () => {
  it("is made with the app's own request, read back as sign-up still to do, given its sign-up link, and deleted", async () => {
    const raw = new Stripe(RAW_KEY);
    const { ownerAccountParams } = await import("@/lib/payments/account-params");
    const { connectState, flagsFromStripeAccount } = await import("@/lib/payments/account-state");
    const made = await raw.v2.core.accounts.create(
      ownerAccountParams({ email: null, metadata: { app_id: "house-starter-check", tenant_id: "check" } }),
    );
    try {
      expect(made.id).toMatch(/^acct_/);
      expect(connectState(flagsFromStripeAccount(await raw.accounts.retrieve(made.id)))).toBe("onboarding_incomplete");
      const link = await raw.accountLinks.create({
        account: made.id,
        type: "account_onboarding",
        refresh_url: "https://example.com/api/payments/connect/refresh",
        return_url: "https://example.com/api/payments/connect/return",
      });
      expect(link.url).toMatch(/^https:\/\/connect\.stripe\.com\//);
      const platform = await raw.accounts.retrieveCurrent();
      const where = platform.settings?.dashboard?.display_name || platform.business_profile?.name || "(no name)";
      console.log(
        `client payments check: an owner's account was made, read back and given its sign-up link on real Stripe ` +
          `(Stripe account "${where}", …${platform.id.slice(-6)}, test mode)`,
      );
      // The proof's test owner, made or reused through the API (tests/integration/proof-owner.ts),
      // and a test card payment on it read back with Stripe's fee — so a change in what Stripe
      // accepts shows on the pull request, not first at the proof after the merge
      // (AUTO-401-FIX6 stopped there: a hand sign-up Stripe's dashboard cannot finish).
      const owner = await ensureProofOwner(raw, (l) => console.log(`client payments check: ${l}`));
      const pi = await raw.paymentIntents.create(
        {
          amount: 100,
          currency: (owner.default_currency ?? "gbp").toLowerCase(),
          payment_method: "pm_card_visa",
          confirm: true,
          automatic_payment_methods: { enabled: true, allow_redirects: "never" },
          metadata: { purpose: "house-starter owner check" },
        },
        { stripeAccount: owner.id },
      );
      expect(pi.status).toBe("succeeded");
      // Read back through the app's own call, as its payment handler does.
      process.env.STRIPE_SECRET_KEY = RAW_KEY;
      const { stripeCalls } = await import("@/lib/payments/stripe-calls");
      const { breakdown, waitedMs } = await waitForBreakdown(() => stripeCalls.paymentBreakdown(owner.id, pi.id));
      console.log(
        `client payments check: a test card payment on the owner was taken and read back through the app's own call ` +
          `after ${waitedMs}ms: ${breakdown ? `gross ${breakdown.gross}, Stripe fee ${breakdown.fee}, net ${breakdown.net}` : "no fee record from Stripe"}`,
      );
      // The breakdown is read from Stripe's balance entry and adds up (gross − fee = net is
      // checked by the app's own reader); this platform-run owner's fee is 0 (proof-owner.ts).
      expect(breakdown).not.toBeNull();
      expect(breakdown!.gross).toBe(100);
    } finally {
      await raw.accounts.del(made.id);
    }
  }, 300_000); // a new test owner may take Stripe up to three minutes to check (proof-owner.ts)
});

describe.skipIf(!PROOF)("client payments on real Stripe test mode (#401)", () => {
  let raw: Stripe;
  let calls: typeof import("@/lib/payments/stripe-calls").stripeCalls;

  beforeAll(async () => {
    if (!REAL_KEY) {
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

  it("on the proof's test owner: price, payment page, a real card payment, settled from Stripe's balance entry", async () => {
    const owner = await ensureProofOwner(raw, say);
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
    // Stripe writes the owner's balance entry (the fee) a few seconds after the payment
    // (3.6s on house-starter PR #190's run); its payment notice comes after that, so wait.
    expect((await waitForBreakdown(() => calls.paymentBreakdown(owner.id, pi.id))).breakdown).not.toBeNull();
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
    // Stripe's fee as its balance entry records it: 0 for this platform-run test owner,
    // whose processing fees the platform pays (tests/integration/proof-owner.ts); a real
    // owner's non-zero fee is seen at the K9Coach rebuild (app-business-core #846).
    expect(settled.fee).toBeGreaterThanOrEqual(0);
    expect(settled.net).toBe(2500 - settled.fee!);
    say(`request settled from Stripe's balance entry: gross 2500, Stripe fee ${settled.fee}, net ${settled.net}`);
    say("passed");
  }, 300_000); // a new test owner may take Stripe up to three minutes to check (proof-owner.ts)
});
