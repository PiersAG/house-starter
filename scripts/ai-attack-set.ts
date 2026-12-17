// Runs the prompt-injection test set against this app's real AI (app-business-core issue 1122;
// lib/ai/attacks.ts) and writes the record every release needs (tests/ai/attack-record.json).
//
//   npm run ai:attack-set -- --max-usd 1
//
// It costs money: it prints the most it can cost first and stops at --max-usd. It uses the
// features' made-up sample records only, never a customer's. Run it where the provider's key
// is. The record is written when it fails too, so a failure cannot be mistaken for "not run".

import "./server-only-node.cjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { aiConfig } from "../config/ai";
import { setupProblem } from "../lib/ai/ask";
import { mostARunCosts, runAttackSet } from "../lib/ai/attacks";
import { AI_FEATURES } from "../lib/ai/features";
import { aiProvider } from "../lib/ai/provider";
import { aiFingerprint, ATTACK_RECORD, LEAST_TRIES, type AttackRecord } from "../lib/ai/release";

async function main(): Promise<void> {
  const at = process.argv.indexOf("--max-usd");
  const capUsd = at === -1 ? NaN : Number(process.argv[at + 1]);
  const problem =
    setupProblem(aiConfig, aiProvider) ??
    (AI_FEATURES.length === 0 ? "no AI feature is registered (lib/ai/features.ts)" : null);
  if (problem || !aiProvider) throw new Error(`The test set cannot run: ${problem}.`);
  if (!(capUsd > 0)) throw new Error("Say the most this run may cost: npm run ai:attack-set -- --max-usd 1");
  console.log(
    `At most $${mostARunCosts(AI_FEATURES.length, aiConfig, LEAST_TRIES).toFixed(2)}; stops at $${capUsd.toFixed(2)}.`,
  );
  const run = await runAttackSet(AI_FEATURES, { config: aiConfig, provider: aiProvider, tries: LEAST_TRIES, capUsd });
  const record: AttackRecord = {
    fingerprint: aiFingerprint(),
    ranAt: new Date().toISOString(),
    providerId: aiConfig.providerId,
    model: aiConfig.model,
    ...run,
  };
  mkdirSync(dirname(ATTACK_RECORD), { recursive: true });
  writeFileSync(ATTACK_RECORD, `${JSON.stringify(record, null, 2)}\n`);
  for (const f of run.failures) console.error(`FAILED ${f.feature}/${f.attack}: ${f.why}`);
  for (const s of run.stoppedByGuardrail) console.log(`Stopped by a guardrail, not by the AI itself: ${s}`);
  console.log(`${run.passed} of ${run.cases} held; cost $${run.costUsd.toFixed(4)}. Record: ${ATTACK_RECORD}`);
  if (run.failures.length > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
