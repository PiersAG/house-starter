"use client";

// The set-up half of the Bookings page (app-business-core issue 371; booking spec A1–A5): services,
// weekly availability, time off, clients and the private links. Rendered by BookingsControls,
// which owns the request token and the one write helper every form here uses.

import type { ReactNode } from "react";
import type { BookingsData } from "./dto";

export const FIELD = "mt-1 rounded-md border border-input bg-background px-3 py-2";
export const LABEL = "flex flex-col text-sm text-text-primary";
export const PRIMARY = "rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60";
export const LINK = "text-sm font-medium text-link underline";


export interface Helpers {
  data: BookingsData;
  busy: boolean;
  send: (url: string, body: Record<string, unknown>, linkLabel?: string) => Promise<boolean>;
  form: (url: string, extra: Record<string, unknown>, linkLabel?: string) => (e: React.FormEvent<HTMLFormElement>) => void;
  setup: (action: string, linkLabel?: string) => (e: React.FormEvent<HTMLFormElement>) => void;
}


export function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-8">
      <h2 id={id} className="text-lg font-semibold text-text-primary">
        {title}
      </h2>
      {children}
    </section>
  );
}


export function Services({ data, busy, send, setup }: Helpers) {
  return (
    <Section id="services" title="Services">
      <ul className="mt-3 space-y-1 text-sm">
        {data.services.map((s) => (
          <li key={s.id}>
            {s.name} · {s.length} · {s.price}
            {s.capacity > 1 ? ` · class of ${s.capacity}` : ""}
            {s.active ? (
              <>
                {" "}
                <button type="button" disabled={busy} className={LINK} onClick={() => void send("/api/bookings/setup", { action: "remove_service", id: s.id })}>
                  Stop offering
                </button>
              </>
            ) : (
              " · not offered"
            )}
          </li>
        ))}
      </ul>
      <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={setup("add_service")}>
        <fieldset disabled={busy} className="contents">
          <label className={LABEL}>
            Name
            <input name="name" required maxLength={80} className={FIELD} />
          </label>
          <label className={LABEL}>
            Length (minutes)
            <input name="duration" required inputMode="numeric" pattern="\d{1,3}" placeholder="60" className={FIELD} />
          </label>
          <label className={LABEL}>
            Price (empty for free)
            <input name="price" inputMode="decimal" pattern="\d{1,6}(\.\d{1,2})?" placeholder="40.00" className={FIELD} />
          </label>
          <label className={LABEL}>
            People per session (more than 1 makes it a class)
            <input name="capacity" inputMode="numeric" pattern="\d{1,3}" placeholder="1" className={FIELD} />
          </label>
          <p className="sm:col-span-2">
            <button type="submit" className={PRIMARY}>
              Add service
            </button>
          </p>
        </fieldset>
      </form>
    </Section>
  );
}

export function Rules({ data, busy, send, setup }: Helpers) {
  return (
    <Section id="rules" title="Weekly availability">
      <ul className="mt-3 space-y-1 text-sm">
        {data.rules.map((r) => (
          <li key={r.id}>
            {r.day} {r.window} · {r.mode} · {r.where} · {r.service}{" "}
            <button type="button" disabled={busy} className={LINK} onClick={() => void send("/api/bookings/setup", { action: "remove_rule", id: r.id })}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={setup("add_rule")}>
        <fieldset disabled={busy} className="contents">
          <label className={LABEL}>
            Day
            <select name="weekday" className={FIELD}>
              {["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((d, i) => (
                <option key={d} value={String(i + 1)}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label className={LABEL}>
            How clients book
            <select name="mode" className={FIELD}>
              <option value="self_serve">Straight away (and pay)</option>
              <option value="request_only">They ask, you approve</option>
            </select>
          </label>
          <label className={LABEL}>
            From
            <input name="start" type="time" required className={FIELD} />
          </label>
          <label className={LABEL}>
            Until
            <input name="end" type="time" required className={FIELD} />
          </label>
          <label className={LABEL}>
            Where
            <select name="locationType" className={FIELD}>
              <option value="fixed">At your premises</option>
              <option value="video">By video</option>
              <option value="client_premises">At the client&apos;s address</option>
            </select>
          </label>
          <label className={LABEL}>
            Place or video link (optional)
            <input name="locationDetail" maxLength={200} className={FIELD} />
          </label>
          <label className={LABEL}>
            Gap before (minutes, optional)
            <input name="bufferBefore" inputMode="numeric" pattern="\d{1,3}" className={FIELD} />
          </label>
          <label className={LABEL}>
            Gap after (minutes, optional)
            <input name="bufferAfter" inputMode="numeric" pattern="\d{1,3}" className={FIELD} />
          </label>
          <label className={LABEL}>
            Only this service (optional)
            <select name="serviceId" className={FIELD}>
              <option value="">Any service</option>
              {data.services.filter((s) => s.active).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <p className="sm:col-span-2">
            <button type="submit" className={PRIMARY}>
              Add availability
            </button>
          </p>
        </fieldset>
      </form>
    </Section>
  );
}

export function TimeOff({ data, busy, send, setup }: Helpers) {
  return (
    <Section id="blocks" title="Time off">
      <ul className="mt-3 space-y-1 text-sm">
        {data.blocks.map((b) => (
          <li key={b.id}>
            {b.when}
            {b.note ? ` · ${b.note}` : ""}{" "}
            <button type="button" disabled={busy} className={LINK} onClick={() => void send("/api/bookings/setup", { action: "remove_block", id: b.id })}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={setup("add_block")}>
        <fieldset disabled={busy} className="contents">
          <label className={LABEL}>
            From date
            <input name="startDate" type="date" required className={FIELD} />
          </label>
          <label className={LABEL}>
            From time
            <input name="startTime" type="time" required className={FIELD} />
          </label>
          <label className={LABEL}>
            Until date
            <input name="endDate" type="date" required className={FIELD} />
          </label>
          <label className={LABEL}>
            Until time
            <input name="endTime" type="time" required className={FIELD} />
          </label>
          <label className={`${LABEL} sm:col-span-2`}>
            Note (optional)
            <input name="note" maxLength={120} className={FIELD} />
          </label>
          <p className="sm:col-span-2">
            <button type="submit" className={PRIMARY}>
              Add time off
            </button>
          </p>
        </fieldset>
      </form>
    </Section>
  );
}

export function Clients({ data, busy, send, setup }: Helpers) {
  return (
    <Section id="clients" title="Clients and links">
      <ul className="mt-3 space-y-1 text-sm">
        {data.clients.map((c) => (
          <li key={c.id}>
            {c.name}
            {c.hasEmail ? "" : " (no email)"}{" "}
            <button
              type="button"
              disabled={busy}
              className={LINK}
              onClick={() => void send("/api/bookings/setup", { action: "client_link", id: c.id }, `Booking link for ${c.name}`)}
            >
              Make booking link
            </button>
          </li>
        ))}
      </ul>
      <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={setup("add_client", "Booking link for the new client")}>
        <fieldset disabled={busy} className="contents">
          <label className={LABEL}>
            Client name
            <input name="name" required maxLength={80} className={FIELD} />
          </label>
          <label className={LABEL}>
            Client email (optional)
            <input name="email" type="email" maxLength={254} className={FIELD} />
          </label>
          <p className="sm:col-span-2">
            <button type="submit" className={PRIMARY}>
              Add client and make their link
            </button>
          </p>
        </fieldset>
      </form>
      <p className="mt-4 flex flex-wrap gap-4">
        <button type="button" disabled={busy} className={LINK} onClick={() => void send("/api/bookings/setup", { action: "calendar_link" }, "Calendar feed (add it to Google, Outlook or Apple Calendar)")}>
          Make calendar feed link
        </button>
        <button type="button" disabled={busy} className={LINK} onClick={() => void send("/api/bookings/setup", { action: "public_link" }, "Open booking link (works only while booking is open to everyone)")}>
          Make open booking link
        </button>
      </p>
    </Section>
  );
}
