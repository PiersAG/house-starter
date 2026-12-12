// What the owner does (app-business-core issue 371; booking spec A1–A5, C2, D2, D4, E1–E3):
// set up services, weekly rules, blocked-out times and clients; make the private links;
// book a client in by hand; approve or decline requests; cancel bookings (a class session's
// seats all at once) and try a refund again. The routes check the session, the request token
// and the capability, then call these with the owner's own workspace.

import "server-only";

import { BookingRefusal, nowOf, type BookingDeps } from "@/lib/booking/types";
import { blockInput, clientInput, idInput, localInstant, ruleInput, serviceInput } from "@/lib/booking/input";
import { chargeCurrency, readPolicy } from "@/lib/booking/policy";
import { issueBookingLink, linkPath, type BookingLinkKind } from "@/lib/booking/links";
import {
  CANCELLABLE,
  CANCEL_TRIES,
  addBlock,
  addClient,
  addRule,
  addService,
  getBooking,
  getClient,
  getService,
  insertBooking,
  releaseLapsedHolds,
  removeBlock,
  removeRule,
  sessionSeats,
  setServiceActive,
  transition,
} from "@/lib/booking/store";
import { refundBooking } from "@/lib/booking/payment";
import { scheduleReminder, tell } from "@/lib/booking/notify";
import type { Booking } from "@/lib/schema";

const stores = (d: BookingDeps) => ({ tenant: d.tenant, catalog: d.catalog });

export type SetupAction =
  | "add_service"
  | "remove_service"
  | "add_rule"
  | "remove_rule"
  | "add_block"
  | "remove_block"
  | "add_client"
  | "client_link"
  | "calendar_link"
  | "public_link";

/** One set-up change from the owner's Bookings page. Returns a link when one was made. */
export async function setup(
  d: BookingDeps,
  action: unknown,
  form: Record<string, unknown>,
  ownerTimeZone: string,
): Promise<{ link?: string }> {
  switch (action as SetupAction) {
    case "add_service": {
      const v = serviceInput({ name: form.name, duration: form.duration, price: form.price, capacity: form.capacity });
      const currency = await chargeCurrency(stores(d));
      if (v.price > 0 && !currency) {
        throw new BookingRefusal("Switch client payments on before charging for a service, or leave the price empty.", 409);
      }
      await addService(d.tenant, { ...v, currency: currency ?? "GBP" });
      return {};
    }
    case "remove_service":
      if (!(await setServiceActive(d.tenant, idInput(form.id, "a service"), false))) throw new BookingRefusal("That service does not exist.", 404);
      return {};
    case "add_rule": {
      const policy = await readPolicy(stores(d));
      const v = ruleInput(
        {
          weekday: form.weekday,
          start: form.start,
          end: form.end,
          mode: form.mode,
          locationType: form.locationType,
          locationDetail: form.locationDetail,
          bufferBefore: form.bufferBefore,
          bufferAfter: form.bufferAfter,
          serviceId: form.serviceId,
        },
        { before: policy.defaultBufferBeforeMin, after: policy.defaultBufferAfterMin },
        ownerTimeZone,
      );
      if (v.serviceId && !(await getService(d.tenant, v.serviceId))) throw new BookingRefusal("That service does not exist.", 404);
      await addRule(d.tenant, v);
      return {};
    }
    case "remove_rule":
      if (!(await removeRule(d.tenant, idInput(form.id, "a rule")))) throw new BookingRefusal("That rule does not exist.", 404);
      return {};
    case "add_block":
      await addBlock(d.tenant, blockInput({ startDate: form.startDate, startTime: form.startTime, endDate: form.endDate, endTime: form.endTime, note: form.note }, ownerTimeZone));
      return {};
    case "remove_block":
      if (!(await removeBlock(d.tenant, idInput(form.id, "a blocked time")))) throw new BookingRefusal("That blocked time does not exist.", 404);
      return {};
    case "add_client": {
      const c = clientInput(form.name, form.email);
      const id = await addClient(d.tenant, c);
      return { link: await makeLink(d, "client", id) };
    }
    case "client_link": {
      const id = idInput(form.id, "a client");
      if (!(await getClient(d.tenant, id))) throw new BookingRefusal("That client does not exist.", 404);
      return { link: await makeLink(d, "client", id) };
    }
    case "calendar_link":
      return { link: await makeLink(d, "calendar", null) };
    case "public_link":
      return { link: await makeLink(d, "public", null) };
    default:
      throw new BookingRefusal("Choose what to change.", 400);
  }
}

async function makeLink(d: BookingDeps, kind: BookingLinkKind, clientId: string | null): Promise<string> {
  return `${d.origin}${linkPath(kind, await issueBookingLink(d.catalog, d.tenantId, kind, clientId))}`;
}

/** E3: the owner books a client in by hand. Confirmed at once, no payment; it occupies the slot like any other. */
export async function manualBooking(d: BookingDeps, form: Record<string, unknown>, ownerTimeZone: string): Promise<string> {
  const client = await getClient(d.tenant, idInput(form.clientId, "a client"));
  if (!client) throw new BookingRefusal("That client does not exist.", 404);
  const service = await getService(d.tenant, idInput(form.serviceId, "a service"));
  if (!service || !service.active) throw new BookingRefusal("That service does not exist.", 404);
  const starts = localInstant(form.date, form.time, ownerTimeZone, "time");
  const ends = starts + service.durationMin * 60_000;
  await releaseLapsedHolds(d.tenant, nowOf(d));
  const made = await insertBooking(d.tenant, {
    ownerId: d.tenantId,
    serviceId: service.id,
    clientId: client.id,
    clientName: client.name,
    clientEmail: client.email,
    clientTimeZone: null,
    starts,
    ends,
    busyFrom: starts,
    busyTo: ends,
    capacity: service.capacity,
    status: "confirmed",
    mode: "manual",
    locationType: "fixed",
    locationDetail: typeof form.locationDetail === "string" && form.locationDetail.trim() ? form.locationDetail.trim().slice(0, 200) : null,
    holdUntil: null,
  });
  if ("conflict" in made) {
    throw new BookingRefusal(made.conflict === "booking_full" ? "That class is full." : "That time overlaps another booking.", 409);
  }
  const booking = (await getBooking(d.tenant, made.id))!;
  await tell(d, booking, "confirmed", { owner: false });
  await scheduleReminder(d, booking);
  return made.id;
}

export type OwnerAction = "approve" | "decline" | "cancel" | "cancel_session" | "refund";

/** Cancel one booking for the owner: a paid one is paid back in full (the client did not choose it). */
async function ownerCancel(d: BookingDeps, read: Booking): Promise<void> {
  let b: Booking | null = read;
  // Cancel only from the state the refund was worked out from (CANCEL_TRIES in the store).
  for (let attempt = 0; attempt < CANCEL_TRIES; attempt++) {
    if (attempt > 0) b = await getBooking(d.tenant, read.id);
    if (!b || !CANCELLABLE.includes(b.status)) throw new BookingRefusal("That booking has already changed. Reload the page.", 409);
    const paid = b.paymentRequestId !== null && b.status === "confirmed";
    const moved = await transition(d.tenant, b.id, b.status, {
      status: "cancelled",
      cancelledBy: "owner",
      holdUntil: null,
      refund: paid ? "due" : "none",
    });
    if (moved === "stale") continue;
    if (moved !== "changed") throw new BookingRefusal("That booking has already changed. Reload the page.", 409);
    const refunded = paid ? await refundBooking(d, b.id) : false;
    await tell(d, b, "cancelled", { owner: false, refunded });
    return;
  }
  throw new BookingRefusal("That booking is changing just now. Reload the page and try again.", 409);
}

/** Approve, decline, cancel (a whole class session, D4) or try a due refund again. */
export async function ownerAct(d: BookingDeps, bookingId: string, action: unknown): Promise<void> {
  const now = nowOf(d);
  await releaseLapsedHolds(d.tenant, now);
  const b = await getBooking(d.tenant, bookingId);
  if (!b) throw new BookingRefusal("That booking does not exist.", 404);
  const policy = await readPolicy(stores(d));
  switch (action as OwnerAction) {
    case "approve": {
      if (b.status !== "requested") throw new BookingRefusal("Only a request can be approved.", 409);
      const service = await getService(d.tenant, b.serviceId);
      const free = !service || service.price <= 0;
      const moved = await transition(
        d.tenant,
        b.id,
        "requested",
        free ? { status: "confirmed" } : { status: "held", holdUntil: now + policy.approvalHoldHours * 3_600_000 },
      );
      if (moved === "stale") throw new BookingRefusal("That request has already changed. Reload the page.", 409);
      if (moved !== "changed") throw new BookingRefusal("That time has been booked since the request came in. Decline it instead.", 409);
      const after = (await getBooking(d.tenant, b.id))!;
      await tell(d, after, free ? "confirmed" : "approved", { owner: false });
      if (free) await scheduleReminder(d, after);
      return;
    }
    case "decline": {
      if ((await transition(d.tenant, b.id, "requested", { status: "declined" })) !== "changed") {
        throw new BookingRefusal("Only a request can be declined.", 409);
      }
      await tell(d, b, "declined", { owner: false });
      return;
    }
    case "cancel":
      return ownerCancel(d, b);
    case "cancel_session": {
      if (b.capacity <= 1) return ownerCancel(d, b);
      // Policy 7: every seat of the session is cancelled and every paid seat refunded.
      for (const seat of await sessionSeats(d.tenant, b.serviceId, b.starts)) await ownerCancel(d, seat);
      return;
    }
    case "refund":
      if (b.refund !== "due") throw new BookingRefusal("No refund is due on that booking.", 409);
      if (!(await refundBooking(d, b.id))) throw new BookingRefusal("The refund could not be made just now. It is still due; try again later.", 502);
      return;
    default:
      throw new BookingRefusal("Choose what to do with the booking.", 400);
  }
}
