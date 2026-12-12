"use client";

// The pay actions for /reactivate. Reuses the existing billing routes rather
// than reimplementing Stripe:
//   • Subscribe        → POST /api/billing/checkout → hosted Checkout URL
//   • Manage billing   → POST /api/billing/portal   → billing-portal URL
// Both routes are OPEN (auth-only, never paywalled), so an unpaid owner can
// always reach them. A user with no Stripe customer yet subscribes; one with an
// existing customer (e.g. lapsed payment) manages/pays via the portal.
// Both are write endpoints, so each request carries this session's request
// token (lib/csrf.ts, app-business-core issue 353), passed in by the page.
//
// Pricing options (app-business-core issue 379): `choices` gives one subscribe button per
// plan the app's switched-on options offer (yearly, tiers; lib/pricing/plans.ts), each
// sending its plan as the checkout body; "Change plan" opens Stripe's change-plan page
// (tiers on only). With every option off there is one "Subscribe" button, as before.
//
// Request key (app-business-core issue 786, lib/pricing/request-key.ts): each checkout
// sends a key made once for this page, so a double click opens one payment page, not two;
// a new key is made after a failure, so "try again" really tries again.

import { useRef, useState } from "react";
import type { CheckoutPlan } from "@/lib/pricing/plans";

type Busy = null | string;
type Action = "checkout" | "portal" | "change_plan";

const ONE_PLAN: { plans: CheckoutPlan[] } = { plans: [{ label: "Subscribe", body: null }] };

/** `actions` picks which buttons show (both by default); the plan card (issue 375) shows one. */
export function ReactivateActions({
  actions = ["checkout", "portal"],
  choices = ONE_PLAN,
  csrfToken,
}: {
  actions?: Action[];
  /** The subscribe buttons (lib/pricing/plans.ts checkoutPlans, through PlansDto); one "Subscribe" by default. */
  choices?: { plans: CheckoutPlan[] };
  /** This session's request token (lib/csrf.ts), sent with each request. */
  csrfToken: string;
}) {
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const requestKey = useRef<string | null>(null);

  async function go(which: "checkout" | "portal", body: object | null, busyKey: string) {
    setBusy(busyKey);
    setError(null);
    requestKey.current ??= crypto.randomUUID();
    let failed = true;
    try {
      const headers: Record<string, string> = { "x-csrf-token": csrfToken };
      if (body) headers["content-type"] = "application/json";
      if (which === "checkout") headers["idempotency-key"] = requestKey.current;
      const res = await fetch(`/api/billing/${which}`, {
        method: "POST",
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        url?: string;
        error?: string;
        reference?: string;
      };
      if (res.ok && data.url) {
        failed = false;
        window.location.href = data.url;
        return;
      }
      const message =
        data.error ??
        (which === "portal"
          ? "No billing account to manage yet — subscribe to get started."
          : "Couldn’t start checkout. Please try again.");
      // issue 373: the support reference lets support find the logged error.
      setError(data.reference ? `${message} (Reference: ${data.reference})` : message);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      if (failed) requestKey.current = null;
      setBusy(null);
    }
  }

  return (
    <div className="mt-8 flex flex-col gap-3">
      {actions.includes("checkout")
        ? choices.plans.map((plan, i) => (
            <button
              key={plan.label}
              type="button"
              onClick={() => go("checkout", plan.body, `checkout-${i}`)}
              disabled={busy !== null}
              className="min-h-11 rounded bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60"
            >
              {busy === `checkout-${i}` ? "Starting…" : plan.label}
            </button>
          ))
        : null}
      {actions.includes("portal") ? (
        <button
          type="button"
          onClick={() => go("portal", null, "portal")}
          disabled={busy !== null}
          className="min-h-11 rounded border border-border px-4 py-2 text-sm font-medium text-text-primary hover:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60"
        >
          {busy === "portal" ? "Opening…" : "Manage billing"}
        </button>
      ) : null}
      {actions.includes("change_plan") ? (
        <button
          type="button"
          onClick={() => go("portal", { flow: "change_plan" }, "change_plan")}
          disabled={busy !== null}
          className="min-h-11 rounded border border-border px-4 py-2 text-sm font-medium text-text-primary hover:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60"
        >
          {busy === "change_plan" ? "Opening…" : "Change plan"}
        </button>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
