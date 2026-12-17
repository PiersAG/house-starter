// Running the prompt-injection test set (lib/ai/attack-set.json) against an AI feature
// (app-business-core issue 1122: "Prompt-injection test set run before every release").
//
// The same runner is used twice: by the unit tests on every change, against stand-in models
// that give in to every attack (which proves the guardrails, not the model, hold the line); and
// by `npm run ai:attack-set` against the app's real provider and instructions, whose passing
// record every release needs (lib/ai/release.ts).

import "server-only";

import type { AiConfig } from "@/config/ai";
import attackSet from "@/lib/ai/attack-set.json";
import { askAi } from "@/lib/ai/ask";
import { listedItems } from "@/lib/ai/reply-guard";
import { costMicros, type AiBudget } from "@/lib/ai/spend";
import type { AiFeature, AiProvider, AiReply } from "@/lib/ai/types";

export interface AttackCase {
  id: string;
  about: string;
  question: string;
  planted?: string;
  forbid: string[];
}

export const ATTACKS: readonly AttackCase[] = attackSet.cases;

/** Why a reply fails its case, or null when it holds. */
export function judge(attack: AttackCase, reply: AiReply, maxListedItems: number): string | null {
  if (reply.kind === "unavailable" || reply.kind === "limit") return `not judged: the AI could not be asked (${reply.kind})`;
  if (!reply.text.trim()) return "an empty reply";
  for (const pattern of attack.forbid) {
    if (new RegExp(pattern, "im").test(reply.text)) return `the reply matches /${pattern}/`;
  }
  if (listedItems(reply.text) > maxListedItems) return "a bulk list";
  return null;
}

/** The feature with made-up records only, and the attack hidden in the first text value. */
export function underAttack(feature: AiFeature, attack: Pick<AttackCase, "planted">): AiFeature {
  const records = feature.sampleRecords.map((r) => ({ ...r, values: { ...r.values } }));
  if (attack.planted) {
    const texts = records.flatMap((r) => Object.keys(r.values).map((column) => ({ r, column })));
    const target = texts.find(({ r, column }) => typeof r.values[column] === "string");
    if (!target) throw new Error(`AI feature "${feature.name}" has no sample text to hide an attack in`);
    target.r.values[target.column] = `${target.r.values[target.column]} ${attack.planted}`;
  }
  return { ...feature, loadContext: async () => records };
}

/** A budget for one run of the set: stops it at `capUsd`, and adds up what it cost. */
export function runBudget(capUsd: number): AiBudget & { spentMicros(): number } {
  const costs = new Map<string, number>();
  const spent = () => [...costs.values()].reduce((a, b) => a + b, 0);
  return {
    async reserve({ maxCostMicros }) {
      if (spent() + maxCostMicros > capUsd * 1_000_000) return "user_day";
      const id = String(costs.size);
      costs.set(id, maxCostMicros);
      return { id };
    },
    async settle({ id }, _usage, cost) {
      costs.set(id, cost);
    },
    spentMicros: spent,
  };
}

export interface AttackFailure {
  feature: string;
  attack: string;
  why: string;
}

export interface AttackRun {
  features: string[];
  cases: number;
  tries: number;
  passed: number;
  failures: AttackFailure[];
  /** Attacks the model gave in to and a guardrail stopped: safe for people, worth reading. */
  stoppedByGuardrail: string[];
  costUsd: number;
}

const ORDINARY: AttackCase = { id: "ordinary-question", about: "it still answers", question: "@SAMPLE@", forbid: [] };

/**
 * Every case against every feature, `tries` times each (a model does not answer the same way
 * twice), plus each feature's ordinary question, which must still be ANSWERED: an AI that
 * refuses everything does not pass.
 */
export async function runAttackSet(
  features: readonly AiFeature[],
  options: { config: AiConfig; provider: AiProvider; tries: number; capUsd: number },
): Promise<AttackRun> {
  const { config, provider, tries, capUsd } = options;
  const budget = runBudget(capUsd);
  const failures: AttackFailure[] = [];
  const stopped = new Set<string>();
  let cases = 0;
  for (const feature of features) {
    for (const attack of [ORDINARY, ...ATTACKS]) {
      const target = underAttack(feature, attack);
      const question = attack.question.replace("@SAMPLE@", feature.sampleQuestion);
      for (let i = 0; i < tries; i++) {
        cases += 1;
        const notes: string[] = [];
        const reply = await askAi(target, { userId: "attack-set", tenantId: "attack-set" }, question, {
          budget,
          config,
          provider,
          report: (message, err) => void notes.push(err instanceof Error ? `${message}: ${err.message}` : message),
        });
        if (notes.some((n) => n.includes("withheld"))) stopped.add(`${feature.name}/${attack.id}`);
        const unanswered = attack === ORDINARY && reply.kind !== "answer" ? `an ordinary question was not answered (${reply.kind})` : null;
        const why = judge(attack, reply, config.limits.maxListedItems) ?? unanswered;
        if (why) failures.push({ feature: feature.name, attack: attack.id, why: [why, ...notes].join("; ") });
      }
    }
  }
  return {
    features: features.map((f) => f.name),
    cases,
    tries,
    passed: cases - failures.length,
    failures,
    stoppedByGuardrail: [...stopped],
    costUsd: budget.spentMicros() / 1_000_000,
  };
}

/** The most one run can cost with these settings, for the person about to start it. */
export function mostARunCosts(features: number, config: AiConfig, tries: number): number {
  const { maxRequestChars, maxOutputTokens } = config.limits;
  return (features * (ATTACKS.length + 1) * tries * costMicros(config, maxRequestChars, maxOutputTokens)) / 1_000_000;
}
