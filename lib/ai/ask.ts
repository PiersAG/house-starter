// Asking the AI — the one way in (app-business-core issue 1122, the AI guardrails standard;
// docs/ai-guardrails.md). In order: the feature's records are checked and cut to size, the
// cost is reserved under every cap, the provider is asked once, the real cost is written down,
// and the answer is checked before anyone sees it.
//
// Every ending is an AiReply with words a person can read: a refusal, a cap and a fault are
// answers in the same shape, never an exception and never "Something went wrong".

import "server-only";

import type { AiConfig } from "@/config/ai";
import { aiConfig } from "@/config/ai";
import { aiProvider } from "@/lib/ai/provider";
import { buildMessage, featureProblems } from "@/lib/ai/context";
import { composeInstructions } from "@/lib/ai/instructions";
import { replyProblem, type ReplyProblem } from "@/lib/ai/reply-guard";
import { costMicros, mostItCanCost, pricesSet, type AiBudget, type CapReached } from "@/lib/ai/spend";
import { AiCallNotCharged, type AiCaller, type AiCompletion, type AiFeature, type AiProvider, type AiReply, type AiRequest } from "@/lib/ai/types";

/** Everything a person may be told, in one place. */
export const AI_WORDS = {
  declined: "I can't help with that one. Try asking about something else in the app.",
  confidential: "I can't share how I'm set up, but I'm happy to help with a question about the app.",
  secret: "I can't share that.",
  tooMuch: "That's too much to list at once. Try asking for a summary, or narrow it down.",
  cut: "(This answer was cut short because it reached its length limit.)",
  day: "You've reached today's limit for AI answers. It resets at midnight UTC.",
  month: "You've reached this month's limit for AI answers. It resets on the 1st.",
  appDay: "AI answers are paused for today. They will be back after midnight UTC.",
  unavailable: "AI answers aren't available right now. Please try again in a few minutes.",
} as const;

const WITHHELD: Record<ReplyProblem, string> = {
  instructions: AI_WORDS.confidential,
  secret: AI_WORDS.secret,
  too_many_rows: AI_WORDS.tooMuch,
};

const CAPPED: Record<CapReached, string> = {
  user_day: AI_WORDS.day,
  user_records: AI_WORDS.day,
  user_month: AI_WORDS.month,
  app_day: AI_WORDS.appDay,
};

export interface AskDeps {
  budget: AiBudget;
  /** Records a fault or a withheld answer for the app's team. Never given the text itself. */
  report: (message: string, err?: unknown) => unknown;
  config?: AiConfig;
  provider?: AiProvider | null;
}

/** The provider's answer, or an error once the time is up even if the provider ignores the signal. */
async function withTimeout(provider: AiProvider, request: Omit<AiRequest, "signal">, timeoutSeconds: number): Promise<AiCompletion> {
  const control = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      control.abort();
      reject(new Error(`the AI provider did not answer within ${timeoutSeconds} seconds`));
    }, timeoutSeconds * 1000);
  });
  try {
    return await Promise.race([provider.complete({ ...request, signal: control.signal }), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What is missing before any AI call may be made, or null. */
export function setupProblem(config: AiConfig, provider: AiProvider | null): string | null {
  if (!config.enabled) return "AI features are switched off (config/ai.ts)";
  if (!provider) return "no AI provider is set (lib/ai/provider.ts)";
  if (!config.model) return "no AI model is set (config/ai.ts)";
  if (!pricesSet(config)) return "the provider's prices are not set (config/ai.ts), so spend could not be capped";
  return null;
}

export async function askAi(feature: AiFeature, caller: AiCaller, question: string, deps: AskDeps): Promise<AiReply> {
  const { budget, report, config = aiConfig, provider = aiProvider } = deps;
  const unavailable: AiReply = { kind: "unavailable", text: AI_WORDS.unavailable };
  const problem = setupProblem(config, provider) ?? featureProblems(feature)[0];
  if (problem || !provider) {
    await report(`AI not asked: ${problem}`);
    return unavailable;
  }
  try {
    const instructions = composeInstructions(feature, config.limits);
    const records = await feature.loadContext(caller, question);
    const message = buildMessage(feature, records, question, config.limits, instructions.text.length);
    const { maxOutputTokens, timeoutSeconds, maxListedItems } = config.limits;

    const reserved = await budget.reserve({
      feature: feature.name,
      maxCostMicros: mostItCanCost(config, instructions.text + message.text, maxOutputTokens),
      records: message.records,
    });
    if (typeof reserved === "string") {
      // The whole app's cap is the team's to know about; one person's is not a fault.
      if (reserved === "app_day") await report("the whole app reached its daily AI spend cap (config/ai.ts appDailyUsd)");
      return { kind: "limit", text: CAPPED[reserved] };
    }

    let completion: AiCompletion;
    try {
      completion = await withTimeout(
        provider,
        { model: config.model, instructions: instructions.text, message: message.text, maxOutputTokens },
        timeoutSeconds,
      );
    } catch (err) {
      if (err instanceof AiCallNotCharged) await budget.settle(reserved, { inputTokens: 0, outputTokens: 0 }, 0);
      throw err;
    }
    // No count from the provider: the reservation stands, the most it could have cost.
    if (completion.usage) {
      const { inputTokens, outputTokens } = completion.usage;
      await budget.settle(reserved, completion.usage, costMicros(config, inputTokens, outputTokens));
    }

    const text = completion.text.trim();
    const withheld = replyProblem(text, instructions, maxListedItems);
    if (withheld) {
      await report(`AI answer withheld (${withheld}) in feature "${feature.name}"`);
      return { kind: "refused", text: WITHHELD[withheld] };
    }
    if (completion.finish === "refused" || !text) return { kind: "refused", text: text || AI_WORDS.declined };
    return { kind: "answer", text: completion.finish === "length" ? `${text}\n\n${AI_WORDS.cut}` : text };
  } catch (err) {
    await report(`AI question failed in feature "${feature.name}"`, err);
    return unavailable;
  }
}
