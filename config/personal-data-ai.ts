// The personal-data map's entry for AI features (app-business-core issue 1122), spread into
// PERSONAL_DATA_MAP through config/personal-data-features.ts and held by the same tests
// (tests/unit/personal-data-map.test.ts).

import type { DataMapEntry } from "@/config/personal-data-types";

export const AI_DATA_MAP: Record<string, DataMapEntry> = {
  aiUsage: {
    plane: "catalog",
    personal: ["userId", "createdAt"],
    linkedBy: "userId",
    category: "AI usage records",
    holds: "that you asked the app's AI a question, when, and what it cost us — never the question or the answer",
    purpose: "To limit how much AI each account uses, so costs stay under control and the service stays available.",
    lawfulBasis: "legitimate_interests",
    processors: ["vercel", "turso"],
    retention: "90 days.",
    ageLimitDays: 90,
    ageColumn: "createdAt",
    onErasure: { rule: "delete" },
    notPersonal: {
      id: "A random id for the record.",
      feature: "Which of the app's AI features was used.",
      model: "The AI model's name.",
      records: "How many of the app's records the question used.",
      inputTokens: "The length of what was sent.",
      outputTokens: "The length of the answer.",
      costMicros: "What the answer cost us.",
      settled: "Whether the cost is final.",
    },
  },
};
