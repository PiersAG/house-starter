// Paying for a booking (app-business-core issue 371; booking spec P1, P2, B2–B4, C3, D1–D5, R3).
//
// A booking is paid through client payments (issue 401), never a second money path: its payment
// is a payment request in the same table (`payment_requests`, D5 — so it shows on the owner's
// payments board as a settled item), priced on the owner's own Stripe account and paid on
// Stripe's hosted page (P2, SAQ-A), straight into the owner's account with no factory share
// (P1, D1). The page closes when the slot's hold ends (B3). The Connect notice that settles the
// request (lib/payments/webhook.ts) calls bookingPaid() below, which confirms the booking — or,
// when the payment came after the hold ended and someone else has the slot now, cancels it and
// pays the client back (R3).

import "server-only";

import { getPaymentAccount } from "@/lib/payments/accounts";
import { connectState } from "@/lib/payments/account-state";
import { createRequest, getRequest, recordCheckoutPage, removeUnpricedRequest, setRequestPrice } from "@/lib/payments/requests";
import { PAGE_CLOSE_SLACK_MS } from "@/lib/payments/service";
import { formatDateTime } from "@/lib/locale/format";
import type { Booking, PaymentRequest } from "@/lib/schema";
import { BookingRefusal, nowOf, type BookingDeps } from "@/lib/booking/types";
import { bookingForPayment, getBooking, getService, setRefund, transition } from "@/lib/booking/store";
import { scheduleReminder, tell } from "@/lib/booking/notify";

/** The reference a booking's payment request carries, so the notice finds the booking. */
export const linkedRefFor = (bookingId: string): string => `booking:${bookingId}`;

/** Stripe's range for when a payment page closes (Checkout's expires_at). */
const MIN_PAGE_MS = 31 * 60_000;
const MAX_PAGE_MS = 24 * 3_600_000 - 60_000;

export type PayOutcome = { kind: "checkout"; url: string } | { kind: "paid" };

/**
 * Open (or reuse) the payment page for a held booking. One page at a time, as client payments'
 * links: a page still open is reused, a new one is made only once Stripe has closed the old one.
 */
export async function openBookingPayment(d: BookingDeps, booking: Booking, returnPath: string): Promise<PayOutcome> {
  const now = nowOf(d);
  if (booking.status === "confirmed") return { kind: "paid" };
  if (booking.status !== "held" || booking.holdUntil === null || booking.holdUntil <= now) {
    throw new BookingRefusal("This time is no longer held for you. Please choose a time again.", 409);
  }
  const service = await getService(d.tenant, booking.serviceId);
  if (!service || service.price <= 0) throw new Error("lib/booking/payment.ts: a held booking whose service has no price.");
  const account = await getPaymentAccount(d.catalog, d.tenantId);
  if (!account || connectState(account) !== "active") {
    throw new BookingRefusal("This business cannot take payments right now. Please contact them.", 409);
  }
  let requestId = booking.paymentRequestId;
  if (!requestId) {
    const when = formatDateTime(booking.starts, { locale: "en-GB", timeZone: booking.clientTimeZone ?? "UTC" });
    requestId = await createRequest(d.tenant, {
      clientName: booking.clientName,
      clientEmail: booking.clientEmail,
      description: `${service.name} — ${when}`.slice(0, 200),
      amount: service.price,
      currency: service.currency,
      interval: null,
      linkedRef: linkedRefFor(booking.id),
    });
    try {
      const price = await d.payments.createPrice(account.stripeAccountId, {
        description: service.name,
        amount: service.price,
        currency: service.currency,
        interval: null,
        metadata: { app_id: d.appId, request_id: requestId },
      });
      await setRequestPrice(d.tenant, requestId, price);
    } catch (err) {
      await removeUnpricedRequest(d.tenant, requestId);
      throw err;
    }
    if ((await transition(d.tenant, booking.id, "held", { paymentRequestId: requestId })) !== "changed") {
      await removeUnpricedRequest(d.tenant, requestId);
      throw new BookingRefusal("This time is no longer held for you. Please choose a time again.", 409);
    }
  }
  const req = await getRequest(d.tenant, requestId);
  if (!req || !req.stripePriceId) throw new Error("lib/booking/payment.ts: a booking's payment request has no price.");
  if (req.status === "paid") return { kind: "paid" };
  const open = (r: PaymentRequest) =>
    r.checkoutSessionId && r.checkoutUrl && r.checkoutExpiresAt && now < r.checkoutExpiresAt.getTime() + PAGE_CLOSE_SLACK_MS ? r.checkoutUrl : null;
  const current = open(req);
  if (current) return { kind: "checkout", url: current };
  const closes = Math.min(Math.max(booking.holdUntil, now + MIN_PAGE_MS), now + MAX_PAGE_MS);
  const back = `${d.origin}${returnPath}`;
  const page = await d.payments.createCheckout(account.stripeAccountId, {
    priceId: req.stripePriceId,
    recurring: false,
    paymentMethods: await d.paymentMethods(),
    successUrl: `${back}?paid=1`,
    cancelUrl: back,
    metadata: { app_id: d.appId, tenant_id: d.tenantId, request_id: req.id },
    customerEmail: req.clientEmail,
    expiresAt: new Date(closes),
  });
  if (await recordCheckoutPage(d.tenant, req.id, req.checkoutSessionId, page)) return { kind: "checkout", url: page.url };
  const latest = await getRequest(d.tenant, req.id);
  if (latest?.status === "paid") return { kind: "paid" };
  const winner = latest ? open(latest) : null;
  if (winner) return { kind: "checkout", url: winner };
  throw new Error("lib/booking/payment.ts: the booking's payment page changed while this one was made, and it has none open.");
}

/**
 * Pay a booking back on the owner's account, once (its refund moves from due to refunded). A
 * booking whose payment never landed has nothing to pay back. A failure is reported and the
 * refund stays due: the owner's Bookings page shows it with a button to try again.
 */
export async function refundBooking(d: BookingDeps, bookingId: string): Promise<boolean> {
  const booking = await getBooking(d.tenant, bookingId);
  if (!booking || booking.refund !== "due") return false;
  const req = booking.paymentRequestId ? await getRequest(d.tenant, booking.paymentRequestId) : null;
  if (!req || req.status !== "paid" || !req.paymentIntentId) {
    await setRefund(d.tenant, booking.id, "due", "none");
    return false;
  }
  const account = await getPaymentAccount(d.catalog, d.tenantId);
  try {
    if (!account) throw new Error("the workspace has no payout account");
    await d.stripe.refund(account.stripeAccountId, req.paymentIntentId, { app_id: d.appId, booking_id: booking.id });
  } catch (err) {
    await d.report("booking: a refund could not be made; it stays due", { booking: booking.id, error: String(err) });
    return false;
  }
  return setRefund(d.tenant, booking.id, "due", "refunded");
}

/**
 * The Connect notice settled a payment request (called by lib/payments/webhook.ts every time a
 * request is found paid, so a retried notice finishes what a failed one started). Only a
 * booking's request does anything here.
 */
export async function bookingPaid(d: BookingDeps, request: PaymentRequest): Promise<void> {
  if (request.status !== "paid" || !request.linkedRef?.startsWith(linkedRefFor(""))) return;
  const booking = await bookingForPayment(d.tenant, request.id);
  if (!booking) {
    await d.report("booking: a booking's payment landed but the booking is not there", { request: request.id });
    return;
  }
  if (booking.status === "confirmed") return;
  if (booking.status === "held" || booking.status === "expired") {
    const moved = await transition(d.tenant, booking.id, ["held", "expired"], { status: "confirmed", holdUntil: null });
    if (moved === "changed") {
      const confirmed = (await getBooking(d.tenant, booking.id))!;
      await tell(d, confirmed, "confirmed");
      await scheduleReminder(d, confirmed);
      return;
    }
    if (moved === "stale") return bookingPaid(d, request);
    // R3: paid after the hold ended, and someone else has the slot now.
    await transition(d.tenant, booking.id, ["held", "expired"], { status: "cancelled", cancelledBy: "system", refund: "due", holdUntil: null });
    const refunded = await refundBooking(d, booking.id);
    await tell(d, booking, "slot_taken", { owner: false, refunded });
    await d.report("booking: a payment landed after its slot was taken; it is being paid back", { booking: booking.id });
    return;
  }
  // Cancelled or declined before the payment landed: pay it back.
  if (booking.refund === "none" && (booking.status === "cancelled" || booking.status === "declined")) {
    await setRefund(d.tenant, booking.id, "none", "due");
  }
  await refundBooking(d, booking.id);
}
