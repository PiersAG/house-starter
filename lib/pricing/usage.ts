// Recording a billable action (app-business-core issue 379). The one call app code makes
// when an action it charges for or counts has succeeded:
//
//   • the billable-event row (lib/usage/billable-events.ts, the single record billing and
//     analytics both read; Matt Murphy #258 (3));
//   • with credits on, the part of the action's cost the period's included credits no
//     longer cover is drawn from the credits the account bought (lib/pricing/credits.ts);
//   • with metered usage on, the action is reported to Stripe's metered billing through the
//     background queue (lib/pricing/metering.ts).
//
// Each step is keyed by the event's id, so a retried request (the same `eventId`) is
// recorded, drawn and reported once. App code calls this, never recordBillableEvent
// directly: tests/unit/pricing-usage.test.ts holds that, so no route can count an action
// without charging for it.

import "server-only";

import { randomUUID } from "node:crypto";
import { recordBillableEvent, type BillableEventInput } from "@/lib/usage/billable-events";
import { BILLABLE_ACTIONS } from "@/config/billable-actions";
import { submitJob } from "@/lib/jobs/queue";
import { creditBalance } from "@/lib/pricing/entitlements";
import { spendBoughtCredits } from "@/lib/pricing/credits";
import { METER_JOB_KIND, type MeterPayload } from "@/lib/pricing/metering";
import { appPricing, type PricingContext } from "@/lib/pricing/options";
import type { AppDatabase } from "@/lib/users";

export interface UsageRecorded {
  /** False when an event with this id was already recorded (a retry): nothing else is done. */
  recorded: boolean;
  /** Bought credits this action spent. */
  boughtCreditsSpent: number;
  /** True when the action was handed to the queue for Stripe's metered billing. */
  metered: boolean;
  eventId: string;
}

export interface RecordUsageOptions {
  ctx?: PricingContext;
  actions?: readonly string[];
  /** Hands the meter report to the queue; the queue's own submit by default. */
  submit?: typeof submitJob;
}

export async function recordUsage(
  db: AppDatabase,
  input: BillableEventInput,
  options: RecordUsageOptions = {},
): Promise<UsageRecorded> {
  const ctx = options.ctx ?? appPricing();
  const eventId = input.eventId ?? randomUUID();
  const at = input.at ?? new Date();
  const quantity = input.quantity ?? 1;
  const recorded = await recordBillableEvent(
    db,
    { ...input, eventId, at, quantity },
    options.actions ?? BILLABLE_ACTIONS,
  );
  const out: UsageRecorded = { recorded, boughtCreditsSpent: 0, metered: false, eventId };
  if (!recorded) return out;

  const cost = ctx.switches.credits ? (ctx.config.creditCosts[input.action] ?? 0) * quantity : 0;
  if (cost > 0) {
    // The period's spend now includes this action; what it cost beyond the allowance left
    // before it comes from the bought credits.
    const balance = await creditBalance(db, input.userId, ctx, at);
    const included = balance.included ?? 0;
    const leftBefore = Math.max(0, included - (balance.spent - cost));
    const fromBought = Math.max(0, cost - leftBefore);
    if (fromBought > 0) {
      await spendBoughtCredits(db, { userId: input.userId, credits: fromBought, ref: eventId, at });
      out.boughtCreditsSpent = fromBought;
    }
  }

  const eventName = ctx.switches.meteredUsage ? ctx.config.meters[input.action] : undefined;
  if (eventName) {
    const payload: MeterPayload = {
      userId: input.userId,
      eventName,
      value: quantity,
      identifier: eventId,
      timestamp: Math.floor(at.getTime() / 1000),
    };
    await (options.submit ?? submitJob)(db, {
      kind: METER_JOB_KIND,
      payload,
      key: `meter:${eventId}`,
      userId: input.userId,
    });
    out.metered = true;
  }
  return out;
}
