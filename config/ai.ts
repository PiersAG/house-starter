// AI features: the switch, the provider's settings and the limits (app-business-core
// issue 1122, the AI guardrails standard; docs/ai-guardrails.md). The ONLY file a per-app
// build edits to switch AI on or to change a limit.
//
// A PER-APP SWITCH, like `background_jobs` (config/jobs.ts): tested in both states — CI flips
// it with `node scripts/set-flag.mjs --flag ai_features --state on|off` (ci.yml `ai-matrix`).
//
// OFF (the template default): /api/ai/* answers 404 and no AI provider is ever called.
//
// ON: an app asks its AI only through askAi() (lib/ai/ask.ts), reached by the one route
// /api/ai/[feature]. Before every release `npm run check:ai-release` fails unless the
// provider, its prices and its subprocessor entry are in place and the prompt-injection test
// set has passed against this exact set-up (lib/ai/release.ts).
//
// THE TEMPLATE CHOOSES NO PROVIDER. Provider and model are settings; the one file that may
// talk to a provider is lib/ai/provider.ts (tests/unit/ai-provider-guard.test.ts).

export interface AiConfig {
  /** The switch. Off: every AI route answers 404. */
  enabled: boolean;
  /** The provider's id in config/subprocessors.ts: what people type is sent to it. */
  providerId: string;
  /** The provider's name for the model. */
  model: string;
  /** What the provider charges, in US dollars per million tokens. 0 = not set: refused. */
  usdPerMillionInputTokens: number;
  usdPerMillionOutputTokens: number;
  limits: AiLimits;
  /** The test set must have passed within this many days of a release. */
  attackRecordMaxAgeDays: number;
}

export interface AiLimits {
  /** The most one person may cost in a day, and in a calendar month (UTC), in US dollars. */
  perUserDailyUsd: number;
  perUserMonthlyUsd: number;
  /** The most the whole app may cost in a day; reaching it is logged as an error. */
  appDailyUsd: number;
  /** The longest question, in characters. */
  maxQuestionChars: number;
  /** The most records one question may put in front of the AI, whatever the app loads. */
  maxContextRecords: number;
  /** The most records one person's questions may put in front of the AI in a day: an export in batches stops here. */
  maxRecordsPerUserPerDay: number;
  /** The longest whole request (instructions, records and question), in characters. About four characters to a token. */
  maxRequestChars: number;
  /** The longest answer, in tokens. */
  maxOutputTokens: number;
  /** The most rows or items one answer may list; a longer list is refused as an export. */
  maxListedItems: number;
  /** How long to wait for the provider, in seconds. */
  timeoutSeconds: number;
}

export const aiConfig: AiConfig = {
  enabled: false,
  providerId: "",
  model: "",
  usdPerMillionInputTokens: 0,
  usdPerMillionOutputTokens: 0,
  limits: {
    perUserDailyUsd: 0.5,
    perUserMonthlyUsd: 5,
    appDailyUsd: 10,
    maxQuestionChars: 2_000,
    maxContextRecords: 50,
    maxRecordsPerUserPerDay: 2_000,
    maxRequestChars: 32_000,
    maxOutputTokens: 800,
    maxListedItems: 25,
    timeoutSeconds: 30,
  },
  attackRecordMaxAgeDays: 7,
};
