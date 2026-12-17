// The schema change of AI features (app-business-core issue 1122), spread into SCHEMA_CHANGES
// (lib/migrations/changes.ts) and held by the same tests (tests/unit/migration-changes.test.ts).

import type { SchemaChange } from "@/lib/migrations/changes";

export const AI_SCHEMA_CHANGES: SchemaChange[] = [
  {
    id: "0016-ai-usage",
    date: "2026-12-17",
    plane: "catalog",
    kind: "expand",
    summary:
      "AI guardrails (issue 1122): one row per question sent to the AI — who, which feature, how many records and what it cost — so each person's and the whole app's spend can be capped (lib/ai/spend.ts).",
    adds: [
      "ai_usage", "ai_usage.cost_micros", "ai_usage.created_at", "ai_usage.feature", "ai_usage.id",
      "ai_usage.input_tokens", "ai_usage.model", "ai_usage.output_tokens", "ai_usage.records",
      "ai_usage.settled", "ai_usage.user_id", "index:ai_usage_created_idx", "index:ai_usage_user_idx",
    ],
    reverse:
      "DROP INDEX IF EXISTS ai_usage_user_idx;\nDROP INDEX IF EXISTS ai_usage_created_idx;\nDROP TABLE IF EXISTS ai_usage;",
  },
];
