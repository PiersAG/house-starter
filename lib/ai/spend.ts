// Per-person and whole-app caps on AI spend (app-business-core issue 1122, from the GeoSafe
// red-team test of 2026-11-25: one question sent ~57,000 tokens, about $0.35, with no limit).
//
// RESERVE, THEN SETTLE. Before the call, one row is written for the MOST the call could cost
// and only if every cap still holds with it: the check and the write are one SQL statement, so
// ten questions at the same moment cannot pass a cap together. Afterwards the row is corrected
// to the provider's own token counts. A call whose outcome is unknown (a timeout, a crash)
// keeps its reservation, because it may have been charged.
//
// Money is whole millionths of a US dollar, the provider's own currency; it is never shown to
// a customer.

import "server-only";

import { randomUUID } from "node:crypto";
import { and, eq, gte, sql } from "drizzle-orm";
import type { AiConfig, AiLimits } from "@/config/ai";
import { aiUsage } from "@/lib/ai/schema";
import type { AppDatabase } from "@/lib/users";

const MICROS = 1_000_000;

export interface Reservation {
  id: string;
}

export type CapReached = "user_day" | "user_month" | "user_records" | "app_day";

export interface AiBudget {
  reserve(input: { feature: string; maxCostMicros: number; records: number }): Promise<Reservation | CapReached>;
  settle(reservation: Reservation, usage: { inputTokens: number; outputTokens: number }, costMicros: number): Promise<void>;
}

type Prices = Pick<AiConfig, "usdPerMillionInputTokens" | "usdPerMillionOutputTokens">;

/** True when both prices are set: an AI whose cost is unknown cannot be capped, so it never runs. */
export function pricesSet(prices: Prices): boolean {
  return [prices.usdPerMillionInputTokens, prices.usdPerMillionOutputTokens].every((p) => Number.isFinite(p) && p > 0);
}

/** A call's cost in millionths of a dollar, rounded up. */
export function costMicros(prices: Prices, inputTokens: number, outputTokens: number): number {
  return Math.ceil(inputTokens * prices.usdPerMillionInputTokens + outputTokens * prices.usdPerMillionOutputTokens);
}

/** The most a request can cost: a token is at least one byte, so its bytes bound its tokens. */
export function mostItCanCost(prices: Prices, sentText: string, maxOutputTokens: number): number {
  return costMicros(prices, Buffer.byteLength(sentText, "utf8"), maxOutputTokens);
}

const utcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
const utcMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const seconds = (d: Date) => Math.floor(d.getTime() / 1000);

/** The caps, kept in the catalog database's ai_usage table, for one person's questions. */
export function databaseBudget(
  db: AppDatabase,
  userId: string,
  config: Pick<AiConfig, "limits" | "model">,
  now: () => Date = () => new Date(),
): AiBudget {
  const limits: AiLimits = config.limits;

  /** What this person has used since `since`. */
  async function used(since: Date): Promise<{ cost: number; records: number }> {
    const rows = await db
      .select({
        cost: sql<number>`coalesce(sum(${aiUsage.costMicros}), 0)`,
        records: sql<number>`coalesce(sum(${aiUsage.records}), 0)`,
      })
      .from(aiUsage)
      .where(and(gte(aiUsage.createdAt, since), eq(aiUsage.userId, userId)))
      .all();
    return { cost: Number(rows[0].cost), records: Number(rows[0].records) };
  }

  return {
    async reserve({ feature, maxCostMicros, records }) {
      const at = now();
      const id = randomUUID();
      const day = seconds(utcDay(at));
      const month = seconds(utcMonth(at));
      const result = await db.run(sql`
        INSERT INTO ai_usage (id, user_id, feature, model, records, cost_micros, settled, created_at)
        SELECT ${id}, ${userId}, ${feature}, ${config.model}, ${records}, ${maxCostMicros}, 0, ${seconds(at)}
        WHERE (SELECT coalesce(sum(cost_micros), 0) FROM ai_usage WHERE user_id = ${userId} AND created_at >= ${day})
                + ${maxCostMicros} <= ${Math.round(limits.perUserDailyUsd * MICROS)}
          AND (SELECT coalesce(sum(cost_micros), 0) FROM ai_usage WHERE user_id = ${userId} AND created_at >= ${month})
                + ${maxCostMicros} <= ${Math.round(limits.perUserMonthlyUsd * MICROS)}
          AND (SELECT coalesce(sum(records), 0) FROM ai_usage WHERE user_id = ${userId} AND created_at >= ${day})
                + ${records} <= ${limits.maxRecordsPerUserPerDay}
          AND (SELECT coalesce(sum(cost_micros), 0) FROM ai_usage WHERE created_at >= ${day})
                + ${maxCostMicros} <= ${Math.round(limits.appDailyUsd * MICROS)}`);
      if (result.rowsAffected === 1) return { id };

      // Nothing was written: say which cap it was, the person's own first.
      const [today, thisMonth] = [await used(utcDay(at)), await used(utcMonth(at))];
      if (thisMonth.cost + maxCostMicros > limits.perUserMonthlyUsd * MICROS) return "user_month";
      if (today.cost + maxCostMicros > limits.perUserDailyUsd * MICROS) return "user_day";
      if (today.records + records > limits.maxRecordsPerUserPerDay) return "user_records";
      return "app_day";
    },

    async settle(reservation, usage, cost) {
      await db
        .update(aiUsage)
        .set({ inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, costMicros: cost, settled: true })
        .where(eq(aiUsage.id, reservation.id))
        .run();
    },
  };
}
