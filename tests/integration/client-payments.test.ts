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
// Outside that proof run (CLIENT_PAYMENTS_PROOF unset) the proof is skipped: it needs
// Connect switched on and an onboarded test owner, which a pull request's run does not
// have. Inside it, a missing key or a missing owner FAILS, loudly — never a skip.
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

const PROOF = process.env.CLIENT_PAYMENTS_PROOF === "1";
const RAW_KEY = process.env.STRIPE_TEST_SECRET_KEY ?? "";
const REAL_KEY = /^sk_test_/.test(RAW_KEY) && !RAW_KEY.includes("ci-") && !RAW_KEY.toLowerCase().includes("dummy");
const say = (line: string) => console.log(`client payments proof: ${line}`);

// One connected account as the person doing the test sign-up needs to see it: whether
// payments and payouts are on, whether its details were sent, and what Stripe itself
// still asks for (its own reason and the items due), so an unfinished sign-up names
// what is left instead of only "not finished" (AUTO-401-FIX6: the CEO's click-through
// left …iau5CU with "details not sent" and the proof could not say why).
function describeAccount(a: Stripe.Account): string {
  const due = [...new Set([...(a.requirements?.past_due ?? []), ...(a.requirements?.currently_due ?? [])])];
  const reason = a.requirements?.disabled_reason;
  return (
    `…${a.id.slice(-6)} (charges ${a.charges_enabled ? "on" : "off"}, payouts ${a.payouts_enabled ? "on" : "off"}, ` +
    `details ${a.details_submitted ? "sent" : "not sent"}` +
    (reason ? `, Stripe's reason: ${reason}` : "") +
    (due.length ? `, Stripe still asks for: ${due.join(", ")}` : "") +
    ")"
  );
}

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
      // Say on every run whether the test owner the proof needs is ready, and if not what
      // Stripe still asks for, so an unfinished sign-up shows on the pull request, not
      // first at the proof after the merge. A report only: a pull request needs no owner.
      const others = (await raw.accounts.list({ limit: 100 })).data.filter((a) => a.id !== made.id);
      const ready = others.find((a) => a.charges_enabled && a.payouts_enabled);
      console.log(
        `client payments check: test owner for the proof ${ready ? `ready (…${ready.id.slice(-6)})` : "NOT ready"}; ` +
          `connected accounts: ${others.length}${others.length ? ` — ${others.map(describeAccount).join("; ")}` : ""}`,
      );
      if (!ready) {
        // The owner's account is an Accounts v2 account: its own list of what is still due
        // says what each item is and who must act (the owner, or the platform).
        for (const a of others) {
          const v2 = await raw.v2.core.accounts.retrieve(a.id, { include: ["requirements"] });
          const items = (v2.requirements?.entries ?? []).map((e) => `${e.description} (from ${e.awaiting_action_from})`);
          console.log(`client payments check: …${a.id.slice(-6)} still due in Stripe: ${items.length ? items.join("; ") : "nothing listed"}`);
        }
      }
    } finally {
      await raw.accounts.del(made.id);
    }
  });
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

  it("on the signed-up test owner: price, payment page, a real card payment, settled with Stripe's fee", async () => {
    const accounts = await raw.accounts.list({ limit: 100 });
    const owner = accounts.data.find((a) => a.charges_enabled && a.payouts_enabled);
    if (!owner) {
      // Say where the owner was looked for and what was there, so the person who did the
      // sign-up can see at once whether it went to another Stripe account or is unfinished.
      const platform = await raw.accounts.retrieveCurrent();
      const where = platform.settings?.dashboard?.display_name || platform.business_profile?.name || "(no name)";
      const seen = accounts.data.map(describeAccount).join("; ");
      throw new Error(
        `No connected test owner has finished Stripe's sign-up on the Stripe account "${where}" ` +
          `(…${platform.id.slice(-6)}), the one the test key belongs to, in test mode. ` +
          `Connected accounts found there: ${accounts.data.length}${seen ? ` — ${seen}` : ""}. ` +
          "At landing, the CEO completes Stripe's test sign-up for one test owner on that account " +
          "(Stripe dashboard, test mode: Connect → Connected accounts).",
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
