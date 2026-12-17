// The AI usage table (app-business-core issue 1122), re-exported by lib/schema.ts through
// lib/capability-schemas.ts. Pure table definition. DDL: lib/ai/sql.ts.

import "server-only";

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * CATALOG. One row per question sent to the AI: who, which feature, how many records it put in
 * front of the AI, and what it cost in millionths of a US dollar. Written BEFORE the call with
 * the most it could cost (`settled` false) and corrected after it, so questions asked at the
 * same moment cannot pass a cap together. Never the question, the answer or the records.
 * Written only by lib/ai/spend.ts.
 */
export const aiUsage = sqliteTable("ai_usage", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  feature: text("feature").notNull(),
  model: text("model").notNull(),
  records: integer("records").notNull().default(0),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  costMicros: integer("cost_micros").notNull(),
  settled: integer("settled", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});
