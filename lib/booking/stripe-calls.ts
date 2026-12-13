// Booking's one Stripe call of its own (app-business-core issue 371; booking spec D2, D4, R3):
// paying a booking back on the owner's connected account. Every other Stripe call booking
// makes is client payments' (lib/payments/stripe-calls.ts): its price, its payment page and
// the notice that the payment landed. The services take this as a parameter
// (lib/booking/types.ts), so every rule is tested against a simulated Stripe; the routes pass
// this, and tests/integration/booking-refund.test.ts runs it on real Stripe test mode.
//
// The call is listed, with the right it needs (Refunds, Write), in lib/billing/permissions.ts,
// so the restricted key production runs on can be given exactly that right
// (tests/unit/stripe-permissions.test.ts holds the list to the code). Installed with that row
// by one CEO-run step (rule 22), because that list is a gate-locked money file.
//
// The refund runs ON THE OWNER'S connected account (`stripeAccount`): the client paid the owner
// directly (a direct charge, no application fee), so the money goes back from the owner's
// balance to the client's card, in full (no `amount`: the whole of what is left to refund).

import "server-only";

import type Stripe from "stripe";
import { getStripe } from "@/lib/billing/stripe";
import type { BookingStripe } from "@/lib/booking/types";

const isStripeError = (err: unknown): err is { type: string; code?: string } =>
  typeof err === "object" && err !== null && typeof (err as { type?: unknown }).type === "string";

export const bookingStripeCalls: BookingStripe = {
  async refund(accountId, paymentIntentId, metadata) {
    try {
      const refund: Stripe.Refund = await getStripe().refunds.create(
        { payment_intent: paymentIntentId, metadata },
        // One refund per booking: a retry (a failed attempt tried again from the owner's
        // Bookings page, or a notice delivered twice) gets Stripe's first answer back, never a
        // second refund.
        { stripeAccount: accountId, idempotencyKey: `booking-refund-${metadata.booking_id}` },
      );
      return { id: refund.id };
    } catch (err) {
      // Already paid back in full (for example by the owner in Stripe's own dashboard): the
      // client has the money, so the booking's refund is done. Every other failure is thrown,
      // reported by the caller, and the refund stays due.
      if (isStripeError(err) && err.code === "charge_already_refunded") return { id: "already_refunded" };
      throw err;
    }
  },
};
