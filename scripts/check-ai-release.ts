// The release check for AI features (app-business-core issue 1122; lib/ai/release.ts).
//
//   npm run check:ai-release
//
// Exit 0: AI is off, or on with everything in place and the prompt-injection test set passed
// for exactly this set-up. Exit 1: every reason it may not be released, one per line.

import "./server-only-node.cjs";
import { existsSync, readFileSync } from "node:fs";
import { aiConfig } from "../config/ai";
import { SUBPROCESSORS } from "../config/subprocessors";
import { AI_FEATURES } from "../lib/ai/features";
import { aiProvider } from "../lib/ai/provider";
import { aiFingerprint, ATTACK_RECORD, releaseProblems, type AttackRecord } from "../lib/ai/release";

const problems = releaseProblems({
  config: aiConfig,
  provider: aiProvider,
  features: AI_FEATURES,
  subprocessors: SUBPROCESSORS,
  record: existsSync(ATTACK_RECORD) ? (JSON.parse(readFileSync(ATTACK_RECORD, "utf8")) as AttackRecord) : null,
  fingerprint: aiFingerprint(),
  now: new Date(),
});
for (const problem of problems) console.error(`::error::AI release check: ${problem}`);
if (problems.length > 0) process.exit(1);
console.log(
  aiConfig.enabled
    ? "AI release check: the prompt-injection test set passed for exactly this set-up."
    : "AI release check: AI features are off (config/ai.ts); nothing to check.",
);
