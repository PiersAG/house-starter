// The payments-due board, the payout-account states and amounts (app-business-core issue
// 401; billing-gap-fill-spec W2.2, WP4, W5). Acceptance item 3: three seeded due items
// render GREEN/AMBER/RED by the registry's thresholds, and changing billing.due_soon_days
// as owner re-bands them with no deploy.

import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { ageDays, band, sortForBoard } from "@/lib/payments/board";
import { connectState, flagsFromStripeAccount, STATE_COPY } from "@/lib/payments/account-state";
import { breakdownFrom, parseAmount } from "@/lib/payments/money";
import { formatMoney } from "@/lib/locale/format";
import { checkoutMethods, TESTED_METHODS } from "@/lib/payments/methods";
import { ALL_DEFINITIONS } from "@/lib/settings/registry";
import { PAYMENT_PATHS } from "../e2e/payment-paths";

const NOW = new Date("2026-12-10T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const def = (key: string) => ALL_DEFINITIONS.find((d) => d.key === key)!;

describe("the payments-due board (W4.1)", () => {
  const overdueDays = def("billing.overdue_display_days").factoryDefault as number;
  const dueSoonDays = def("billing.due_soon_days").factoryDefault as number;
  const seeded = [
    { name: "green", status: "due" as const, createdAt: daysAgo(1) },
    { name: "amber", status: "due" as const, createdAt: daysAgo(5) },
    { name: "red", status: "due" as const, createdAt: daysAgo(9) },
  ];

  it("bands three seeded due items GREEN, AMBER and RED by the registry's defaults", () => {
    expect({ overdueDays, dueSoonDays }).toEqual({ overdueDays: 7, dueSoonDays: 3 });
    expect(seeded.map((i) => band(i, NOW, { overdueDays, dueSoonDays }))).toEqual(["green", "amber", "red"]);
  });

  it("changing billing.due_soon_days re-bands them, with no code change", () => {
    expect(seeded.map((i) => band(i, NOW, { overdueDays, dueSoonDays: 0 }))).toEqual(["green", "green", "red"]);
    expect(seeded.map((i) => band(i, NOW, { overdueDays, dueSoonDays: 7 }))).toEqual(["amber", "amber", "red"]);
  });

  it("a paid item is paid whatever its age; the most urgent come first", () => {
    expect(band({ status: "paid", createdAt: daysAgo(100) }, NOW, { overdueDays, dueSoonDays })).toBe("paid");
    const sorted = sortForBoard([{ status: "paid" as const, createdAt: daysAgo(30) }, ...seeded], NOW, { overdueDays, dueSoonDays });
    expect(sorted.map((i) => ("name" in i ? i.name : "paid"))).toEqual(["red", "amber", "green", "paid"]);
    expect(ageDays(daysAgo(-1), NOW)).toBe(0);
  });

  it("both thresholds are owner-editable registry settings behind the payments capability (W5.1)", () => {
    for (const key of ["billing.overdue_display_days", "billing.due_soon_days", "billing.payment_requests_enabled", "billing.currency", "billing.payment_methods", "billing.invoice_notes"]) {
      expect(def(key)?.requiresFlag, key).toBe("payments");
      expect(def(key)?.ownerEditable, key).not.toBe(false);
    }
  });

  it("no policy number is written into the client-payments code (W5.2)", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
    for (const f of [...files("lib/payments"), ...files("app/api/payments"), ...files("app/dashboard/payments")]) {
      const code = readFileSync(f, "utf8").replace(/\/\/.*$/gm, "");
      expect(code, f).not.toMatch(/overdueDays:\s*\d|dueSoonDays:\s*\d|(overdue|due_soon)_?days\s*=\s*\d/i);
    }
  });
});

describe("the payout account's state (W2.2)", () => {
  it("not connected → onboarding incomplete → active → restricted", () => {
    expect(connectState(null)).toBe("not_connected");
    const f = flagsFromStripeAccount({});
    expect(connectState(f)).toBe("onboarding_incomplete");
    expect(connectState({ ...f, chargesEnabled: true, payoutsEnabled: true })).toBe("active");
    expect(connectState({ ...f, detailsSubmitted: true })).toBe("restricted");
    expect(connectState({ ...f, chargesEnabled: true, disabledReason: "requirements.past_due" })).toBe("restricted");
    expect(connectState({ ...f, payoutsEnabled: true })).toBe("restricted");
    // A brand-new Accounts v2 account, as Stripe reads it back before any sign-up
    // (house-starter PR #188, real test account): past due means "sign-up still to do".
    const fresh = flagsFromStripeAccount({
      charges_enabled: false,
      payouts_enabled: false,
      details_submitted: false,
      requirements: { disabled_reason: "requirements.past_due" },
    });
    expect(connectState(fresh)).toBe("onboarding_incomplete");
    expect(connectState({ ...fresh, disabledReason: "rejected.fraud" })).toBe("restricted");
    expect(connectState({ ...fresh, disabledReason: "platform_paused" })).toBe("restricted");
    expect(flagsFromStripeAccount({ charges_enabled: true, payouts_enabled: true, details_submitted: true, requirements: { disabled_reason: null } })).toEqual({
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      disabledReason: null,
    });
  });

  it("every state but active offers the owner one way on, in plain words", () => {
    expect(STATE_COPY.active.action).toBeNull();
    for (const s of ["not_connected", "onboarding_incomplete", "restricted"] as const) expect(STATE_COPY[s].action).toBeTruthy();
    expect(STATE_COPY.not_connected.body).toMatch(/takes no share/);
  });
});

describe("amounts (W4.2)", () => {
  it("are whole pence, parsed from what the owner types", () => {
    expect(parseAmount("25")).toBe(2500);
    expect(parseAmount("25.5")).toBe(2550);
    expect(parseAmount(" 1.00 ")).toBe(100);
    expect(parseAmount("10000.00")).toBe(1_000_000);
    for (const bad of ["0.99", "10000.01", "1,000", "£5", "5.", ".5", "1e3", "NaN"]) expect(parseAmount(bad), bad).toBeNull();
    expect(formatMoney(2550, "GBP")).toBe("£25.50");
  });

  it("show gross, Stripe's fee and net, and refuse a balance that does not add up", () => {
    expect(breakdownFrom({ amount: 2500, fee: 58, net: 2442 })).toEqual({ gross: 2500, fee: 58, net: 2442 });
    expect(breakdownFrom(null)).toBeNull();
    expect(breakdownFrom({ amount: 2500 })).toBeNull();
    expect(() => breakdownFrom({ amount: 2500, fee: 58, net: 2500 })).toThrow(/does not add up/);
  });
});

describe("payment methods (Matt Murphy #146)", () => {
  it("offers only methods with a tested payment path, wallets through card", () => {
    const paths = new Set(PAYMENT_PATHS.map((p) => p.method));
    for (const m of TESTED_METHODS) expect(paths.has(m), m).toBe(true);
    expect(checkoutMethods(["card", "apple_pay", "google_pay"])).toEqual(["card"]);
    expect(checkoutMethods(["bacs_debit"])).toEqual(["card"]);
    expect(checkoutMethods("nonsense")).toEqual(["card"]);
  });
});
