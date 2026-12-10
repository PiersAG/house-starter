// TEMPORARY PROBE (app-business-core #401, Dispatch AUTO-401-FIX5) — removed before the
// PR is handed over. Stripe refused `accounts.create({ type: "standard" })` on the
// template's test account (ci.yml run 48648940940: "Stripe no longer recommends
// Accounts v1 for new Connect integrations. Create connected accounts with POST
// /v2/core/accounts instead."). This reads, on the real test account, which of the
// calls client payments makes work on an account made through Accounts v2, and what
// the connected accounts already there look like. It fails when the v2 account cannot
// be made.

import { describe, expect, it } from "vitest";
import Stripe from "stripe";

const RAW_KEY = process.env.STRIPE_TEST_SECRET_KEY ?? "";
const REAL = /^sk_test_/.test(RAW_KEY) && !RAW_KEY.includes("ci-") && !RAW_KEY.toLowerCase().includes("dummy");
const say = (line: string) => console.log(`connect probe: ${line}`);
const tail = (id: string) => `…${id.slice(-6)}`;
const why = (e: unknown) => {
  const err = e as { type?: string; code?: string; message?: string };
  return `${err.type ?? "error"} ${err.code ?? ""}: ${(err.message ?? String(e)).split("\n")[0]}`;
};

describe.skipIf(!REAL)("Connect Accounts v2 probe (#401)", () => {
  it("reads which calls work", async () => {
    const raw = new Stripe(RAW_KEY);
    say(`key given: yes`);

    const v1 = await raw.accounts.list({ limit: 100 });
    say(`v1 list: ${v1.data.length} connected account(s)`);
    for (const a of v1.data) {
      say(
        `  v1 ${tail(a.id)} type=${a.type} controller=${a.controller?.type ?? "-"} ` +
          `dashboard=${a.controller?.stripe_dashboard?.type ?? "-"} charges=${a.charges_enabled} ` +
          `payouts=${a.payouts_enabled} details=${a.details_submitted} ` +
          `disabled=${a.requirements?.disabled_reason ?? "-"} country=${a.country} ` +
          `currency=${a.default_currency} created=${new Date((a.created ?? 0) * 1000).toISOString()}`,
      );
    }

    try {
      const v2list = await raw.v2.core.accounts.list({ limit: 20 });
      say(`v2 list: ${v2list.data.length} account(s)`);
      for (const a of v2list.data) {
        say(`  v2 ${tail(a.id)} dashboard=${a.dashboard ?? "-"} configs=${(a.applied_configurations ?? []).join(",")} created=${a.created}`);
      }
    } catch (e) {
      say(`v2 list FAILED ${why(e)}`);
    }

    let made: string | null = null;
    try {
      const acct = await raw.v2.core.accounts.create({
        identity: { country: "GB" },
        dashboard: "full",
        defaults: { responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
        configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
        include: ["configuration.merchant", "requirements"],
        metadata: { app_id: "house-starter-proof", tenant_id: "proof" },
      });
      made = acct.id;
      say(`v2 create OK ${tail(acct.id)} configs=${(acct.applied_configurations ?? []).join(",")}`);
    } catch (e) {
      say(`v2 create FAILED ${why(e)}`);
    }

    if (made) {
      try {
        const a = await raw.accounts.retrieve(made);
        say(
          `v1 retrieve OK type=${a.type} charges=${a.charges_enabled} payouts=${a.payouts_enabled} ` +
            `details=${a.details_submitted} disabled=${a.requirements?.disabled_reason ?? "-"}`,
        );
      } catch (e) {
        say(`v1 retrieve FAILED ${why(e)}`);
      }
      try {
        const l = await raw.accountLinks.create({
          account: made,
          type: "account_onboarding",
          refresh_url: "https://example.com/api/payments/connect/refresh",
          return_url: "https://example.com/api/payments/connect/return",
        });
        say(`v1 accountLinks OK ${l.url.slice(0, 32)}`);
      } catch (e) {
        say(`v1 accountLinks FAILED ${why(e)}`);
      }
      try {
        const l = await raw.v2.core.accountLinks.create({
          account: made,
          use_case: {
            type: "account_onboarding",
            account_onboarding: {
              configurations: ["merchant"],
              refresh_url: "https://example.com/api/payments/connect/refresh",
              return_url: "https://example.com/api/payments/connect/return",
            },
          },
        });
        say(`v2 accountLinks OK ${l.url.slice(0, 32)}`);
      } catch (e) {
        say(`v2 accountLinks FAILED ${why(e)}`);
      }
      try {
        await raw.accounts.del(made);
        say("v1 del OK");
      } catch (e) {
        say(`v1 del FAILED ${why(e)}`);
        try {
          await raw.v2.core.accounts.close(made, { applied_configurations: ["merchant"] });
          say("v2 close OK");
        } catch (e2) {
          say(`v2 close FAILED ${why(e2)}`);
        }
      }
    }
    expect(made, "the v2 account could not be made").not.toBeNull();
  });
});
