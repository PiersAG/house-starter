// Booking's policies, read from the settings registry (app-business-core issue 371; the CEO's
// decided policies 1–7, defaults in lib/settings/booking.settings.ts, owner-editable where the
// definition allows). Read once per request, so one request sees one set of rules.

import "server-only";

import { getSetting } from "@/lib/settings/resolver";
import { isCapabilityEnabled } from "@/lib/capabilities/flags";
import type { AppDatabase } from "@/lib/users";

export interface BookingPolicy {
  access: "gated" | "public";
  defaultBufferBeforeMin: number;
  defaultBufferAfterMin: number;
  minNoticeHours: number;
  maxAdvanceDays: number;
  holdMinutes: number;
  approvalHoldHours: number;
  cancellationCutoffHours: number;
  rescheduleAllowed: boolean;
  classCancelBulkRefund: boolean;
}

/** At most this many bookings a client may have waiting (held or requested) at once. */
export const MAX_PENDING_PER_CLIENT = 3;

export async function readPolicy(stores: { tenant: AppDatabase; catalog: AppDatabase }): Promise<BookingPolicy> {
  const num = async (key: string) => Number(await getSetting(stores, key));
  return {
    access: (await getSetting(stores, "booking.access")) === "public" ? "public" : "gated",
    defaultBufferBeforeMin: await num("booking.default_buffer_before_min"),
    defaultBufferAfterMin: await num("booking.default_buffer_after_min"),
    minNoticeHours: await num("booking.min_notice_hours"),
    maxAdvanceDays: await num("booking.max_advance_days"),
    holdMinutes: await num("booking.hold_minutes"),
    approvalHoldHours: await num("booking.approval_hold_hours"),
    cancellationCutoffHours: await num("booking.cancellation_cutoff_hours"),
    rescheduleAllowed: (await getSetting(stores, "booking.reschedule_allowed")) === true,
    classCancelBulkRefund: (await getSetting(stores, "booking.class_cancel_bulk_refund")) === true,
  };
}

/** The currency services are charged in: client payments' setting while payments are on, else none. */
export async function chargeCurrency(stores: { tenant: AppDatabase; catalog: AppDatabase }): Promise<string | null> {
  if (!isCapabilityEnabled("payments")) return null;
  return String(await getSetting(stores, "billing.currency"));
}

/** True when `starts` is further away than the cancellation cutoff (policies 2 and 3). */
export function outsideCutoff(policy: BookingPolicy, starts: number, now: number): boolean {
  return starts - now > policy.cancellationCutoffHours * 3_600_000;
}
