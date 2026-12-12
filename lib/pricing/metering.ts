// Metered usage (app-business-core issue 379; Matt Murphy #258 (2): "credit system with
// Stripe metered usage"): each billable action listed in config/pricing.ts `meters` is
// reported to Stripe's metered billing, so the subscription's usage price charges for it.
//
// The report is a background job ("billing.meter_event"), never a call inside the request:
// the action has already happened, and a Stripe hiccup is retried with longer and longer
// waits rather than lost (lib/jobs/runner.ts). The billable event's id is the meter event's
// `identifier`, which Stripe counts once, and the job's request key, which the queue counts
// once, so a retried action is never charged twice. An account with no Stripe customer (an
// owner, tester or comp account, which uses the app free) has nothing to report.

import "server-only";

import { getSubscriptionByUserId } from "@/lib/billing/subscriptions";
import { PermanentJobError, registerJobKind } from "@/lib/jobs/registry";
import { sendMeterEvent, type MeterEventInput } from "@/lib/pricing/stripe-meter";

export type MeterPayload = {
  userId: string;
  eventName: string;
  value: number;
  identifier: string;
  timestamp: number;
};

export const METER_JOB_KIND = "billing.meter-event";

/** The job's work, with the Stripe call as a parameter so tests use a fake. */
export async function runMeterJob(
  payload: MeterPayload,
  db: Parameters<typeof getSubscriptionByUserId>[0],
  send: (event: MeterEventInput) => Promise<void> = sendMeterEvent,
): Promise<"sent" | "no-customer"> {
  if (!payload.userId || !payload.eventName || !payload.identifier || !(payload.value >= 1)) {
    throw new PermanentJobError("a meter event needs an account, a meter, an id and a value from 1");
  }
  const sub = await getSubscriptionByUserId(db, payload.userId);
  if (!sub?.stripeCustomerId) return "no-customer";
  await send({
    eventName: payload.eventName,
    customerId: sub.stripeCustomerId,
    value: payload.value,
    identifier: payload.identifier,
    timestamp: payload.timestamp,
  });
  return "sent";
}

export const meterJob = registerJobKind<MeterPayload>({
  kind: METER_JOB_KIND,
  maxRunSeconds: 30,
  concurrency: 5,
  async run(payload, ctx) {
    await runMeterJob(payload, ctx.db);
  },
});
