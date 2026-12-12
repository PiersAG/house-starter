"use client";

// The interactive half of the Bookings page (app-business-core issue 371): approve, decline and
// cancel bookings, try a due refund again, book a client in by hand, and set up services, weekly
// rules, blocked-out times, clients and the private links. Every write sends this session's
// request token (lib/csrf.ts).

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { BookingsData } from "./dto";
import { Clients, FIELD, LABEL, LINK, PRIMARY, Rules, Section, Services, TimeOff, type Helpers } from "./BookingsSetup";

const ACTION_LABEL = {
  approve: "Approve",
  decline: "Decline",
  cancel: "Cancel",
  cancel_session: "Cancel the whole class",
  refund: "Try the refund again",
} as const;

async function post(url: string, csrfToken: string, body: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, data };
}


export function BookingsControls({ csrfToken, data }: { csrfToken: string; data: BookingsData }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<{ label: string; url: string } | null>(null);

  async function send(url: string, body: Record<string, unknown>, linkLabel?: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    const { ok, data: out } = await post(url, csrfToken, body);
    setBusy(false);
    if (!ok) {
      setError(typeof out.error === "string" ? out.error : "Something went wrong. Please try again.");
      return false;
    }
    if (linkLabel && typeof out.link === "string") setLink({ label: linkLabel, url: out.link });
    router.refresh();
    return true;
  }

  function form(url: string, extra: Record<string, unknown>, linkLabel?: string) {
    return (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const el = e.currentTarget;
      const values = Object.fromEntries(new FormData(el).entries());
      void send(url, { ...extra, ...values }, linkLabel).then((ok) => ok && el.reset());
    };
  }

  const setup = (action: string, linkLabel?: string) => form("/api/bookings/setup", { action }, linkLabel);

  const h: Helpers = { data, busy, send, form, setup };
  return (
    <>
      {error ? (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {link ? (
        <p className="mt-4 text-sm">
          <label className={LABEL}>
            {link.label} — copy it and keep it private
            <input readOnly value={link.url} className={FIELD} />
          </label>
        </p>
      ) : null}

      <BookingsList {...h} />
      <BookIn {...h} />
      <Services {...h} />
      <Rules {...h} />
      <TimeOff {...h} />
      <Clients {...h} />
    </>
  );
}

function BookingsList({ data, busy, send }: Helpers) {
  return (
    <Section id="bookings-list" title="Bookings">
      {data.bookings.length === 0 ? (
        <p className="mt-3 text-sm text-text-secondary">No bookings yet.</p>
      ) : (
        <ul className="mt-3 divide-y divide-border rounded-md border border-border">
          {data.bookings.map((b) => (
            <li key={b.id} className="p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium text-text-primary">
                  {b.service} — {b.client}
                </span>
                <span className="text-sm font-semibold">{b.status}</span>
              </div>
              <p className="text-sm text-text-secondary">
                {b.when} · {b.where}
                {b.refund ? ` · ${b.refund}` : ""}
              </p>
              {b.actions.length ? (
                <p className="mt-2 flex flex-wrap gap-3">
                  {b.actions.map((a) => (
                    <button key={a} type="button" disabled={busy} className={LINK} onClick={() => void send(`/api/bookings/${b.id}`, { action: a })}>
                      {ACTION_LABEL[a]}
                    </button>
                  ))}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function BookIn({ data, busy, form }: Helpers) {
  return (
    <Section id="book-in" title="Book a client in">
      <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={form("/api/bookings", {})}>
        <fieldset disabled={busy || data.clients.length === 0 || data.services.length === 0} className="contents">
          <label className={LABEL}>
            Client
            <select name="clientId" required className={FIELD}>
              {data.clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className={LABEL}>
            Service
            <select name="serviceId" required className={FIELD}>
              {data.services.filter((s) => s.active).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className={LABEL}>
            Date
            <input name="date" type="date" required className={FIELD} />
          </label>
          <label className={LABEL}>
            Time
            <input name="time" type="time" required className={FIELD} />
          </label>
          <p className="sm:col-span-2">
            <button type="submit" className={PRIMARY}>
              Book in
            </button>
          </p>
        </fieldset>
      </form>
    </Section>
  );
}

