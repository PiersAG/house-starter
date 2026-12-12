// Booking's one Stripe call of its own (app-business-core issue 371; booking spec D2, D4, R3):
// paying a booking back on the owner's connected account. Every other Stripe call booking
// makes is client payments' (lib/payments/stripe-calls.ts): its price, its payment page and
// the notice that the payment landed.
//
// NOT INSTALLED YET. Every Stripe call must be listed, with the right it needs, in
// lib/billing/permissions.ts (tests/unit/stripe-permissions.test.ts holds the list to the
// code), and that list is a gate-locked money file. So this branch carries a placeholder that
// refuses, and booking stays marked not built (config/capabilities.ts `builtCapabilities`):
// the real call, its permission row and the built mark are installed together by one
// CEO-run step of their own (operating contract rules 21 and 22), as client payments' were.
// The services take this as a parameter (lib/booking/types.ts), so every rule is tested
// against a simulated Stripe either way.

import "server-only";

import type { BookingStripe } from "@/lib/booking/types";

export const bookingStripeCalls: BookingStripe = {
  async refund() {
    throw new Error(
      "lib/booking/stripe-calls.ts: booking's refund call is not installed yet (it needs its row in lib/billing/permissions.ts).",
    );
  },
};
