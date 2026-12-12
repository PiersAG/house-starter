// What a client does through their private booking link (app-business-core issue 371; booking
// spec B1–B6, C1, C3, D2, D3; policies 1–5). The link alone finds the workspace and the client
// (lib/booking/links.ts): the client never signs in and never names either.
//
// A booking is made only for a slot the generator offers now (lib/booking/slots.ts), so the
// rules, notice, advance and blocked-out times are always applied on the server; the database's
// triggers then refuse a slot someone else took a moment earlier (B5).

import "server-only";

import { BookingRefusal, nowOf, type BookingDeps } from "@/lib/booking/types";
import { addressInput, clientInput, slotInput } from "@/lib/booking/input";
import { MAX_PENDING_PER_CLIENT, outsideCutoff, readPolicy, type BookingPolicy } from "@/lib/booking/policy";
import { generateSlots, type Slot } from "@/lib/booking/slots";
import { issueBookingLink, linkPath, resolveBookingLink } from "@/lib/booking/links";
import {
  CANCELLABLE,
  CANCEL_TRIES,
  addClient,
  getBooking,
  getClient,
  getService,
  insertBooking,
  listBlocks,
  listBookings,
  listRules,
  listServices,
  occupying,
  pendingForClient,
  releaseLapsedHolds,
  transition,
} from "@/lib/booking/store";
import { openBookingPayment, refundBooking, type PayOutcome } from "@/lib/booking/payment";
import { scheduleReminder, tell } from "@/lib/booking/notify";
import type { Booking, BookingClient, BookingService } from "@/lib/schema";
import type { AppDatabase } from "@/lib/users";

/** The message B5 names: the slot went to someone else a moment ago. */
export const SLOT_TAKEN = "That time was just taken by someone else. Here are the times still free.";

const DAY = 86_400_000;
/** How many days of slots one page lists. */
export const PAGE_DAYS = 7;

const stores = (d: BookingDeps) => ({ tenant: d.tenant, catalog: d.catalog });

/** The workspace and client a client link opens (null: unknown link). */
export async function openClientLink(
  catalog: AppDatabase,
  openTenant: (tenantId: string) => Promise<AppDatabase>,
  token: string,
): Promise<{ tenantId: string; tenant: AppDatabase; client: BookingClient } | null> {
  const link = await resolveBookingLink(catalog, token, "client");
  if (!link?.clientId) return null;
  const tenant = await openTenant(link.tenantId);
  const client = await getClient(tenant, link.clientId);
  return client ? { tenantId: link.tenantId, tenant, client } : null;
}

/** Slots of one service from `from` for `days` days (B1: buffers, blocks and bookings already excluded). */
export async function slotsFor(d: BookingDeps, service: BookingService, policy: BookingPolicy, from: number, days: number): Promise<Slot[]> {
  const now = nowOf(d);
  const to = from + days * DAY;
  return generateSlots({
    rules: await listRules(d.tenant),
    blocks: await listBlocks(d.tenant, from),
    occupying: await occupying(d.tenant, d.tenantId, from),
    service,
    from,
    to,
    now,
    minNoticeHours: policy.minNoticeHours,
    maxAdvanceDays: policy.maxAdvanceDays,
  });
}

export interface ClientView {
  services: BookingService[];
  service: BookingService | null;
  slots: Slot[];
  bookings: (Booking & { serviceName: string; canCancel: boolean; refundIfCancelled: boolean; canReschedule: boolean; canPay: boolean })[];
  policy: BookingPolicy;
}

/** What the client's page shows: the services, the chosen service's free times, their own bookings. */
export async function clientView(d: BookingDeps, client: BookingClient, serviceId: string | null, from: number): Promise<ClientView> {
  const now = nowOf(d);
  await releaseLapsedHolds(d.tenant, now);
  const policy = await readPolicy(stores(d));
  const services = await listServices(d.tenant, true);
  const service = services.find((s) => s.id === serviceId) ?? null;
  const slots = service ? await slotsFor(d, service, policy, Math.max(from, now), PAGE_DAYS) : [];
  const names = new Map((await listServices(d.tenant)).map((s) => [s.id, s.name]));
  const bookings = (await listBookings(d.tenant, { clientId: client.id, since: now })).map((b) => ({
    ...b,
    serviceName: names.get(b.serviceId) ?? "Session",
    canCancel: ["requested", "held", "confirmed"].includes(b.status) && b.starts > now,
    refundIfCancelled: b.status === "confirmed" && b.paymentRequestId !== null && outsideCutoff(policy, b.starts, now),
    canReschedule: b.status === "confirmed" && policy.rescheduleAllowed && outsideCutoff(policy, b.starts, now) && b.capacity <= 1,
    canPay: b.status === "held" && b.holdUntil !== null && b.holdUntil > now,
  }));
  return { services, service, slots, bookings, policy };
}

export type BookOutcome = { kind: "pay"; url: string } | { kind: "done"; message: string };

/**
 * B2–B6, C1: book the slot starting at `startsRaw`. Self-serve: a paid service is held for the
 * hold window and the client goes to pay; a free one is confirmed at once. Request-only: the
 * request waits for the owner (C2) and holds nothing until approved.
 */
export async function clientBook(
  d: BookingDeps,
  client: BookingClient,
  input: { serviceId: unknown; starts: unknown; address: unknown; timeZone: string | null; returnPath: string },
): Promise<BookOutcome> {
  const now = nowOf(d);
  await releaseLapsedHolds(d.tenant, now);
  const policy = await readPolicy(stores(d));
  const service = typeof input.serviceId === "string" ? await getService(d.tenant, input.serviceId) : null;
  if (!service || !service.active) throw new BookingRefusal("Choose a service.", 400);
  const starts = slotInput(input.starts);
  const slot = (await slotsFor(d, service, policy, starts, 1)).find((s) => s.starts === starts);
  if (!slot) throw new BookingRefusal(SLOT_TAKEN, 409);
  if ((await pendingForClient(d.tenant, client.id)) >= MAX_PENDING_PER_CLIENT) {
    throw new BookingRefusal(`You already have ${MAX_PENDING_PER_CLIENT} bookings waiting to be paid or approved. Finish or cancel one first.`, 429);
  }
  const request = slot.mode === "request_only";
  const paid = service.price > 0;
  const made = await insertBooking(d.tenant, {
    ownerId: d.tenantId,
    serviceId: service.id,
    clientId: client.id,
    clientName: client.name,
    clientEmail: client.email,
    clientTimeZone: input.timeZone,
    starts: slot.starts,
    ends: slot.ends,
    busyFrom: slot.busyFrom,
    busyTo: slot.busyTo,
    capacity: service.capacity,
    status: request ? "requested" : paid ? "held" : "confirmed",
    mode: slot.mode,
    locationType: slot.locationType,
    locationDetail: slot.locationType === "client_premises" ? addressInput(input.address) : slot.locationDetail,
    holdUntil: !request && paid ? now + policy.holdMinutes * 60_000 : null,
  });
  if ("conflict" in made) throw new BookingRefusal(SLOT_TAKEN, 409);
  const booking = (await getBooking(d.tenant, made.id))!;
  if (request) {
    await tell(d, booking, "requested");
    return { kind: "done", message: "Your request has been sent. You will get an email when it is approved, with a link to pay." };
  }
  if (!paid) {
    await tell(d, booking, "confirmed");
    await scheduleReminder(d, booking);
    return { kind: "done", message: "You are booked in. A confirmation is on its way." };
  }
  const pay = await openBookingPayment(d, booking, input.returnPath);
  return pay.kind === "checkout" ? { kind: "pay", url: pay.url } : { kind: "done", message: "This booking is already paid." };
}

async function ownBooking(d: BookingDeps, client: BookingClient, bookingId: unknown): Promise<Booking> {
  const b = typeof bookingId === "string" ? await getBooking(d.tenant, bookingId) : null;
  // Another client's booking reads as not there: a link opens only its own client's bookings.
  if (!b || b.clientId !== client.id) throw new BookingRefusal("That booking does not exist.", 404);
  return b;
}

/** C3 / retry: pay for a held booking (an approved request, or a page closed before paying). */
export async function clientPay(d: BookingDeps, client: BookingClient, bookingId: unknown, returnPath: string): Promise<PayOutcome> {
  await releaseLapsedHolds(d.tenant, nowOf(d));
  return openBookingPayment(d, await ownBooking(d, client, bookingId), returnPath);
}

/** Policy 2: cancel. A paid booking is paid back in full outside the cutoff, not at all inside it. */
export async function clientCancel(d: BookingDeps, client: BookingClient, bookingId: unknown): Promise<string> {
  const now = nowOf(d);
  await releaseLapsedHolds(d.tenant, now);
  const policy = await readPolicy(stores(d));
  // The refund is worked out from the booking as read, so the cancel is made only from that same
  // state: a payment landing in between (held → confirmed) makes it stale, and it is read again.
  for (let attempt = 0; attempt < CANCEL_TRIES; attempt++) {
    const b = await ownBooking(d, client, bookingId);
    if (!CANCELLABLE.includes(b.status)) throw new BookingRefusal("That booking can no longer be cancelled.", 409);
    const paid = b.status === "confirmed" && b.paymentRequestId !== null;
    const refund = paid ? (outsideCutoff(policy, b.starts, now) ? "due" : "not_due") : "none";
    const moved = await transition(d.tenant, b.id, b.status, { status: "cancelled", cancelledBy: "client", holdUntil: null, refund });
    if (moved === "stale") continue;
    if (moved !== "changed") throw new BookingRefusal("That booking can no longer be cancelled.", 409);
    return cancelledMessage(d, b, refund);
  }
  throw new BookingRefusal("That booking is changing just now. Reload the page and try again.", 409);
}

async function cancelledMessage(d: BookingDeps, b: Booking, refund: "due" | "not_due" | "none"): Promise<string> {
  const refunded = refund === "due" ? await refundBooking(d, b.id) : false;
  await tell(d, b, "cancelled", { refunded: refund === "due" });
  if (refund === "due" && !refunded) return "Cancelled. Your refund is on its way; the business has been told.";
  if (refund === "due") return "Cancelled. Your payment is being paid back.";
  if (refund === "not_due") return "Cancelled. It was inside the cancellation window, so the payment is not paid back.";
  return "Cancelled.";
}

/** Policy 3, D3: move a confirmed booking to another free time outside the cutoff; the payment carries over. */
export async function clientReschedule(d: BookingDeps, client: BookingClient, bookingId: unknown, startsRaw: unknown): Promise<void> {
  const now = nowOf(d);
  await releaseLapsedHolds(d.tenant, now);
  const b = await ownBooking(d, client, bookingId);
  const policy = await readPolicy(stores(d));
  if (b.status !== "confirmed" || !policy.rescheduleAllowed || b.capacity > 1) throw new BookingRefusal("This booking cannot be moved.", 409);
  if (!outsideCutoff(policy, b.starts, now)) {
    throw new BookingRefusal("It is inside the cancellation window, so it cannot be moved now; cancelling it is still possible.", 409);
  }
  const service = await getService(d.tenant, b.serviceId);
  if (!service) throw new BookingRefusal("This booking cannot be moved.", 409);
  const starts = slotInput(startsRaw);
  // The booking's own time does not stand in its way.
  const others = (await occupying(d.tenant, d.tenantId, starts)).filter((o) => !(o.starts === b.starts && o.busyFrom === b.busyFrom && o.serviceId === b.serviceId));
  const slot = generateSlots({
    rules: await listRules(d.tenant),
    blocks: await listBlocks(d.tenant, starts),
    occupying: others,
    service,
    from: starts,
    to: starts + 1,
    now,
    minNoticeHours: policy.minNoticeHours,
    maxAdvanceDays: policy.maxAdvanceDays,
  })[0];
  if (!slot || slot.mode !== "self_serve") throw new BookingRefusal(SLOT_TAKEN, 409);
  const moved = await transition(d.tenant, b.id, "confirmed", { starts: slot.starts, ends: slot.ends, busyFrom: slot.busyFrom, busyTo: slot.busyTo });
  if (moved === "stale") throw new BookingRefusal("This booking cannot be moved.", 409);
  if (moved !== "changed") throw new BookingRefusal(SLOT_TAKEN, 409);
  const after = (await getBooking(d.tenant, b.id))!;
  await tell(d, after, "rescheduled");
  await scheduleReminder(d, after);
}

/** Policy 1: the open booking page makes a client of whoever books, while the owner has booking open to everyone. */
export async function publicStart(d: BookingDeps, form: { name: unknown; email: unknown }): Promise<string> {
  const policy = await readPolicy(stores(d));
  if (policy.access !== "public") throw new BookingRefusal("This business is not taking bookings here.", 409);
  const c = clientInput(form.name, form.email);
  const id = await addClient(d.tenant, c);
  return linkPath("client", await issueBookingLink(d.catalog, d.tenantId, "client", id));
}

