// The owner's Bookings page (app-business-core issue 371; booking spec A1–A5, C2, E1–E3): every
// booking by status with what can be done to it, the services, the weekly rules, blocked-out
// times and clients, the private links (a client's booking link, the calendar feed, the open
// booking page), and a form to book a client in by hand. Times are on the owner's own clock
// (issue 522). Nothing is sent automatically except the confirmations booking policy 6 names.
//
// Behind the `booking` capability: with it off the edge middleware answers 404 here
// (lib/capabilities/routes.ts), and the page repeats the check.

import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { csrfTokenFor } from "@/lib/csrf";
import { isCapabilityEnabled } from "@/lib/capabilities/flags";
import { getTenantDb } from "@/lib/tenant-context";
import { formatDateTime, formatMoney, formatTime } from "@/lib/locale/format";
import { requestLocaleContext } from "@/lib/locale/resolve";
import { listBlocks, listBookings, listClients, listRules, listServices, releaseLapsedHolds } from "@/lib/booking/store";
import { readPolicy } from "@/lib/booking/policy";
import type { Booking } from "@/lib/schema";
import { BookingsControls } from "./BookingsControls";
import { BookingsDto, type BookingRowData } from "./dto";

export const metadata = { title: "Bookings" };

const DAYS = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const WHERE: Record<string, string> = { fixed: "At your premises", video: "By video", client_premises: "At the client's address" };
const STATUS: Record<string, string> = {
  requested: "Requested",
  held: "Held (waiting for payment)",
  confirmed: "Confirmed",
  expired: "Released (not paid)",
  declined: "Declined",
  cancelled: "Cancelled",
};
const REFUND: Record<string, string> = { none: "", due: "Refund due", refunded: "Paid back", not_due: "No refund (inside the cutoff)" };

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

function actionsFor(b: Booking, now: number): BookingRowData["actions"] {
  const out: BookingRowData["actions"] = [];
  if (b.status === "requested") out.push("approve", "decline");
  if (["requested", "held", "confirmed"].includes(b.status) && b.ends > now) out.push("cancel");
  if (b.capacity > 1 && ["held", "confirmed"].includes(b.status) && b.ends > now) out.push("cancel_session");
  if (b.refund === "due") out.push("refund");
  return out;
}

export default async function BookingsPage() {
  if (!isCapabilityEnabled("booking")) notFound();
  const session = await auth();
  if (!session?.user) redirect("/login");
  const csrfToken = csrfTokenFor(session) ?? "";
  const reader = await requestLocaleContext(catalogDb, session.user.id);
  const tenant = await getTenantDb();
  const now = Date.now();
  await releaseLapsedHolds(tenant, now);
  const policy = await readPolicy({ tenant, catalog: catalogDb });
  const services = await listServices(tenant);
  const names = new Map(services.map((s) => [s.id, s.name]));

  const raw = {
    services: services.map((s) => ({
      id: s.id,
      name: s.name,
      length: `${s.durationMin} minutes`,
      price: s.price > 0 ? formatMoney(s.price, s.currency, reader) : "Free",
      capacity: s.capacity,
      active: s.active,
    })),
    rules: (await listRules(tenant)).map((r) => ({
      id: r.id,
      day: DAYS[r.weekday] ?? "",
      window: `${hhmm(r.startMin)}–${hhmm(r.endMin)} (${r.timeZone})`,
      mode: r.mode === "self_serve" ? "Clients book straight away" : "Clients ask first",
      where: `${WHERE[r.locationType] ?? ""}${r.locationDetail ? ` — ${r.locationDetail}` : ""}`,
      service: r.serviceId ? (names.get(r.serviceId) ?? "") : "Any service",
    })),
    blocks: (await listBlocks(tenant, now)).map((b) => ({
      id: b.id,
      when: `${formatDateTime(b.starts, reader)} – ${formatDateTime(b.ends, reader)}`,
      note: b.note ?? "",
    })),
    clients: (await listClients(tenant)).map((c) => ({ id: c.id, name: c.name, hasEmail: c.email !== null })),
    bookings: (await listBookings(tenant, { since: now - 7 * 86_400_000 })).map((b) => ({
      id: b.id,
      client: b.clientName,
      service: names.get(b.serviceId) ?? "Session",
      when: `${formatDateTime(b.starts, reader)}–${formatTime(b.ends, reader)}`,
      where: `${WHERE[b.locationType] ?? ""}${b.locationDetail ? ` — ${b.locationDetail}` : ""}`,
      status: STATUS[b.status] ?? b.status,
      refund: REFUND[b.refund] ?? "",
      isClass: b.capacity > 1,
      actions: actionsFor(b, now),
    })),
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col p-4 sm:p-6">
      <header className="border-b border-border pb-4">
        <h1 className="text-xl font-semibold text-text-primary">Bookings</h1>
        <p className="mt-1 text-sm text-text-secondary">
          Clients book from your real availability through their private link and pay you directly through Stripe. A
          paid time is held for {policy.holdMinutes} minutes while they pay. Cancelling more than{" "}
          {policy.cancellationCutoffHours} hours before is paid back in full; after that it is not. Change these in
          Settings.
        </p>
        <p className="mt-2 text-sm text-text-secondary">
          Booking is {policy.access === "public" ? "open to everyone with your open booking link" : "for clients you add only"}.
        </p>
      </header>
      <BookingsControls csrfToken={csrfToken} data={BookingsDto.from(raw)} />
    </main>
  );
}
