// What booking's services are given (app-business-core issue 371). The routes pass the real
// databases, Stripe calls and mail path; the tests pass local databases, a simulated Stripe and
// a mail catcher, and set the clock.

import "server-only";

import type { AppDatabase } from "@/lib/users";
import type { PaymentsStripe } from "@/lib/payments/types";
import type { BookingEmailData } from "@/lib/email/templates/booking";

/** A refusal the route answers with a plain sentence. */
export class BookingRefusal extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "BookingRefusal";
  }
}

/** Booking's own Stripe call (lib/booking/stripe-calls.ts): a refund on the owner's account. */
export interface BookingStripe {
  refund(accountId: string, paymentIntentId: string, metadata: { app_id: string; booking_id: string }): Promise<{ id: string }>;
}

export interface BookingMail {
  /** `ownerId`: the workspace owner's account, so erasing it removes a waiting email too. */
  toClient(to: string, data: BookingEmailData, ownerId: string | null): Promise<unknown>;
  toOwner(to: string, data: BookingEmailData, ownerId: string): Promise<unknown>;
  /** A reminder held until `delaySeconds` from now (only with the background queue on). */
  reminder(input: { tenantId: string; bookingId: string; starts: number; delaySeconds: number; ownerId: string | null }): Promise<unknown>;
}

export interface BookingDeps {
  catalog: AppDatabase;
  tenant: AppDatabase;
  tenantId: string;
  /** The app's address, for links in emails and Stripe's return pages. */
  origin: string;
  appName: string;
  appId: string;
  payments: PaymentsStripe;
  stripe: BookingStripe;
  mail: BookingMail;
  /** billing.payment_methods for this workspace. */
  paymentMethods: () => Promise<string[]>;
  /** Where a failure that does not stop the request is recorded (the error log); never swallowed. */
  report: (message: string, context: Record<string, unknown>) => Promise<void>;
  /** The time now in milliseconds (tests set it). */
  now?: () => number;
}

export const nowOf = (d: Pick<BookingDeps, "now">): number => (d.now ?? Date.now)();
