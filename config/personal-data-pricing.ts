// The personal-data map's entry for credit top-ups (app-business-core #379), spread into
// PERSONAL_DATA_MAP (config/personal-data.ts) through config/personal-data-features.ts and
// held by the same tests (tests/unit/personal-data-map.test.ts).

import type { DataMapEntry } from "@/config/personal-data-types";

export const PRICING_DATA_MAP: Record<string, DataMapEntry> = {
  creditLedger: {
    plane: "catalog",
    personal: ["userId", "delta", "reason", "createdAt"],
    linkedBy: "userId",
    category: "Credits you bought",
    holds: "the packs of credits you bought and the credits you spent from them, with when",
    purpose: "To keep the credits you paid for until you use them.",
    lawfulBasis: "contract",
    processors: ["vercel", "turso", "stripe"],
    retention: "While your account is open.",
    onErasure: { rule: "delete" },
    notPersonal: {
      id: "A random id for the entry.",
      ref: "Stripe's id for the purchase, or the app's id for the action that spent the credits.",
    },
  },
};
