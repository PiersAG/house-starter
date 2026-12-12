// The table of bought credits (app-business-core issue 379, credit top-ups), re-exported by
// lib/schema.ts (through lib/capability-schemas.ts), which stays the one schema module
// everything reads. Pure table definition. DDL: lib/pricing/sql.ts.

import "server-only";

import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * CATALOG. Credits a customer bought, and what they spent of them: a pack bought is one
 * row (`reason` "purchase", `delta` the credits added, `ref` Stripe's checkout session id);
 * an action that costs more than the period's included credits draws the rest from here
 * (`reason` "spend", `delta` negative, `ref` the billable event's id). `ref` is unique, so
 * a webhook delivered twice or a retried action is counted once. The balance is the sum of
 * `delta`. Written only by lib/pricing/credits.ts.
 */
export const creditLedger = sqliteTable("credit_ledger", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  delta: integer("delta").notNull(),
  reason: text("reason", { enum: ["purchase", "spend"] }).notNull(),
  ref: text("ref").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export type CreditLedgerRow = typeof creditLedger.$inferSelect;
