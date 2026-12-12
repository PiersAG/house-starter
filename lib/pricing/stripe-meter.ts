// The one Stripe call metered usage makes: one meter event per reported action
// (app-business-core issue 379). Every Stripe call must have its row in the restricted
// key's permission list (lib/billing/permissions.ts, which the factory's safety gate locks),
// so on this branch the call is a placeholder that refuses; the protected change of
// app-business-core issue 1416 installs the real call together with its permission row.
// The job that calls it (lib/pricing/metering.ts) takes it as a parameter, so its tests
// use a fake either way.

import "server-only";

export interface MeterEventInput {
  /** The Stripe meter's event name (config/pricing.ts meters). */
  eventName: string;
  /** The Stripe customer the usage is charged to. */
  customerId: string;
  /** How many units. */
  value: number;
  /** The billable event's id: Stripe counts an identifier once, so a retry is not charged twice. */
  identifier: string;
  /** When the action happened, in seconds since 1970 (Stripe's unit). */
  timestamp: number;
}

export async function sendMeterEvent(event: MeterEventInput): Promise<void> {
  void event;
  throw new Error(
    "lib/pricing/stripe-meter.ts: reporting usage to Stripe is installed with its permission by the protected change of app-business-core issue 1416.",
  );
}
