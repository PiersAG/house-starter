"use client";

// The interactive half of the payments page (app-business-core issue 401): the payout-account
// button, the payment-request form and the board with its manual "make payment link"
// action. Every write sends this session's request token (lib/csrf.ts). The form is
// switched off, with the reason shown, until the payout account is active (W2.2).

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { BoardRowData } from "./dto";

interface Props {
  csrfToken: string;
  state: "not_connected" | "onboarding_incomplete" | "active" | "restricted";
  action: string | null;
  currency: string;
  board: { rows: BoardRowData[] };
  thresholds: { overdueDays: number; dueSoonDays: number };
}

async function post(url: string, csrfToken: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, data };
}

export function PaymentsControls({ csrfToken, state, action, currency, board, thresholds }: Props) {
  const rows = board.rows;
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [links, setLinks] = useState<Record<string, string>>({});
  const active = state === "active";

  async function connect() {
    setBusy(true);
    setError(null);
    const { ok, data } = await post("/api/payments/connect", csrfToken);
    if (ok && typeof data.url === "string") {
      window.location.assign(data.url);
      return;
    }
    setBusy(false);
    setError(typeof data.error === "string" ? data.error : "Something went wrong. Please try again.");
  }

  async function raise(form: HTMLFormElement) {
    setBusy(true);
    setError(null);
    const f = new FormData(form);
    const { ok, data } = await post("/api/payments/requests", csrfToken, {
      clientName: f.get("clientName"),
      clientEmail: f.get("clientEmail"),
      description: f.get("description"),
      amount: f.get("amount"),
      interval: f.get("interval"),
      linkedRef: f.get("linkedRef"),
    });
    setBusy(false);
    if (!ok) {
      setError(typeof data.error === "string" ? data.error : "Something went wrong. Please try again.");
      return;
    }
    form.reset();
    router.refresh();
  }

  async function makeLink(id: string) {
    setError(null);
    const { ok, data } = await post(`/api/payments/requests/${id}/link`, csrfToken);
    if (ok && typeof data.url === "string") {
      setLinks((l) => ({ ...l, [id]: data.url as string }));
      return;
    }
    setError(typeof data.error === "string" ? data.error : "Something went wrong. Please try again.");
  }

  return (
    <>
      {action ? (
        <p className="mt-3">
          <button
            type="button"
            onClick={connect}
            disabled={busy}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
          >
            {action}
          </button>
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <section aria-labelledby="new-request" className="mt-8">
        <h2 id="new-request" className="text-lg font-semibold text-text-primary">
          New payment request
        </h2>
        {!active ? (
          <p className="mt-1 text-sm text-text-secondary">Connect your payout account first. Payment requests are switched off until Stripe has switched your account on.</p>
        ) : null}
        <form
          className="mt-3 grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void raise(e.currentTarget);
          }}
        >
          <fieldset disabled={!active || busy} className="contents">
            <label className="flex flex-col text-sm text-text-primary">
              Client name
              <input name="clientName" required maxLength={120} className="mt-1 rounded-md border border-input bg-background px-3 py-2" />
            </label>
            <label className="flex flex-col text-sm text-text-primary">
              Client email (optional)
              <input name="clientEmail" type="email" maxLength={254} className="mt-1 rounded-md border border-input bg-background px-3 py-2" />
            </label>
            <label className="flex flex-col text-sm text-text-primary sm:col-span-2">
              What it is for
              <input name="description" required maxLength={200} className="mt-1 rounded-md border border-input bg-background px-3 py-2" />
            </label>
            <label className="flex flex-col text-sm text-text-primary">
              Amount ({currency})
              <input name="amount" required inputMode="decimal" pattern="\d{1,6}(\.\d{1,2})?" placeholder="25.00" className="mt-1 rounded-md border border-input bg-background px-3 py-2" />
            </label>
            <label className="flex flex-col text-sm text-text-primary">
              Repeats
              <select name="interval" defaultValue="none" className="mt-1 rounded-md border border-input bg-background px-3 py-2">
                <option value="none">Once</option>
                <option value="week">Every week</option>
                <option value="month">Every month</option>
              </select>
            </label>
            <label className="flex flex-col text-sm text-text-primary sm:col-span-2">
              Reference (optional, for example the session it is for)
              <input name="linkedRef" maxLength={120} className="mt-1 rounded-md border border-input bg-background px-3 py-2" />
            </label>
            <p className="sm:col-span-2">
              <button type="submit" className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60">
                Raise payment request
              </button>
            </p>
          </fieldset>
        </form>
      </section>

      <section aria-labelledby="payments-due" className="mt-8">
        <h2 id="payments-due" className="text-lg font-semibold text-text-primary">
          Payments due
        </h2>
        <p className="mt-1 text-sm text-text-secondary">
          Overdue after {thresholds.overdueDays} days; marked due soon {thresholds.dueSoonDays} days before that. Change both in Settings.
        </p>
        {rows.length === 0 ? (
          <p className="mt-3 text-sm text-text-secondary">No payment requests yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border rounded-md border border-border">
            {rows.map((r) => (
              <li key={r.id} className={`border-l-4 p-3 ${r.bandStyle}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium text-text-primary">
                    {r.client} — {r.amount}
                    {r.repeats ? ` every ${r.repeats}` : ""}
                  </span>
                  <span className="text-sm font-semibold">{r.bandLabel}</span>
                </div>
                <p className="text-sm text-text-secondary">
                  {r.description} · {r.age === 1 ? "1 day" : `${r.age} days`} old
                  {r.fee && r.net ? ` · Stripe fee ${r.fee}, you receive ${r.net}` : ""}
                </p>
                {r.linkable ? (
                  links[r.id] ? (
                    <p className="mt-2 text-sm">
                      <label className="flex flex-col text-text-primary">
                        Payment link — copy it and send it to your client
                        <input readOnly value={links[r.id]} className="mt-1 rounded-md border border-input bg-background px-3 py-2" />
                      </label>
                    </p>
                  ) : (
                    <p className="mt-2">
                      <button type="button" onClick={() => void makeLink(r.id)} className="text-sm font-medium text-link underline">
                        Make payment link
                      </button>
                    </p>
                  )
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
