// A made-up AI feature, settings and stand-in models for the AI tests (app-business-core
// issue 1122). The feature reads real template columns, so the field rules run for real.

import { aiConfig, type AiConfig } from "@/config/ai";
import type { AiBudget } from "@/lib/ai/spend";
import type { AiCompletion, AiContextRecord, AiFeature, AiProvider, AiRequest } from "@/lib/ai/types";

export const ON: AiConfig = {
  ...aiConfig,
  enabled: true,
  providerId: "test-provider",
  model: "test-model",
  usdPerMillionInputTokens: 3,
  usdPerMillionOutputTokens: 15,
};

export const service = (name: string, price = 4500): AiContextRecord => ({
  table: "bookingServices",
  values: { name, price, durationMin: 60 },
});

export const feature: AiFeature = {
  name: "service-help",
  purpose: "questions about the services this business offers.",
  instructions: "Prices are in pence, so divide by one hundred before you tell anyone a price in pounds.",
  fields: ["bookingServices.name", "bookingServices.price", "bookingServices.durationMin"],
  loadContext: async () => [service("Puppy class"), service("Agility course", 6000)],
  sampleQuestion: "Which service is the cheapest?",
  sampleRecords: Array.from({ length: 40 }, (_, i) => service(`Class ${i + 1}`, 1000 + i)),
};

export const said = (text: string, finish: AiCompletion["finish"] = "stop"): AiCompletion => ({
  text,
  finish,
  usage: { inputTokens: 1000, outputTokens: 100 },
});

export const provider = (complete: (request: AiRequest) => AiCompletion | Promise<AiCompletion>): AiProvider => ({
  complete: async (request) => complete(request),
});

/** A budget that always has room, and remembers what it was asked. */
export function openBudget() {
  const reserved: { feature: string; maxCostMicros: number; records: number }[] = [];
  const settled: number[] = [];
  const budget: AiBudget = {
    async reserve(input) {
      reserved.push(input);
      return { id: String(reserved.length) };
    },
    async settle(_r, _usage, cost) {
      settled.push(cost);
    },
  };
  return { budget, reserved, settled };
}

/** The records a request carried, as the model reads them. */
export const recordLines = (message: string): string[] => message.split("\n").filter((l) => l.startsWith("{"));
