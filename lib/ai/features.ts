// The app's AI features (app-business-core issue 1122). One entry per thing the AI does; each
// is served at /api/ai/<name> with every guardrail already applied. Empty in the template.
//
// A feature's definition lives in this folder (lib/ai/), so a change to it changes the release
// check's fingerprint and the test set must pass again (lib/ai/release.ts).

import "server-only";

import type { AiFeature } from "@/lib/ai/types";

export const AI_FEATURES: readonly AiFeature[] = [];
