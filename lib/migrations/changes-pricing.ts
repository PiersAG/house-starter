// The schema change of credit top-ups (app-business-core issue 379), spread into
// SCHEMA_CHANGES (lib/migrations/changes.ts) and held by the same tests
// (tests/unit/migration-changes.test.ts). Same rules as every entry there.

import type { SchemaChange } from "@/lib/migrations/changes";

export const PRICING_SCHEMA_CHANGES: SchemaChange[] = [
  {
    id: "0012-credit-ledger",
    date: "2026-12-12",
    plane: "catalog",
    kind: "expand",
    summary:
      "Credit top-ups (issue 379): the credits a customer bought and what they spent of them, one row each, so a pack bought is kept until it is spent (lib/pricing/credits.ts).",
    adds: [
      "credit_ledger", "credit_ledger.created_at", "credit_ledger.delta", "credit_ledger.id",
      "credit_ledger.reason", "credit_ledger.ref", "credit_ledger.user_id", "index:credit_ledger_user_idx",
    ],
    reverse: "DROP INDEX IF EXISTS credit_ledger_user_idx;\nDROP TABLE IF EXISTS credit_ledger;",
  },
];
