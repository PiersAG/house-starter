// The one Stripe call metered usage makes: one meter event per reported action
// (app-business-core issue 379). Its permission is listed in lib/billing/permissions.ts
// ("Meter Events", Write), installed with this call by the protected change of
// app-business-core issue 1416. The job that calls it (lib/pricing/metering.ts) takes it as
// a parameter, so its unit tests use a fake; its real run against Stripe's test mode is
// tests/integration/pricing-meter.test.ts.

import "server-only";

import { getStripe } from "@/lib/billing/stripe";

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
  // The meter reads the customer from `stripe_customer_id` and the units from `value`,
  // Stripe's default keys: make each meter with them (docs/pricing-options.md).
  await getStripe().billing.meterEvents.create({
    event_name: event.eventName,
    payload: { stripe_customer_id: event.customerId, value: String(event.value) },
    identifier: event.identifier,
    timestamp: event.timestamp,
  });
}
