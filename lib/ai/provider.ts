// The ONE file that may talk to an AI provider (app-business-core issue 1122; the factory is
// AI-provider agnostic, CEO ruling 2026-10-31). No other file may import a provider's library
// or name its address: tests/unit/ai-provider-guard.test.ts fails the build.
//
// The template ships none. An app that uses AI sets `aiProvider` to its adapter here: it maps
// AiRequest to the provider's call, its stop reason to `finish` (a refusal is "refused", never
// an exception) and its token counts to `usage`; it reads its key with readSecret()
// (lib/key-access.json names this file as the reader) and its host goes in
// lib/egress-allow.json. Provider, model and prices are settings in config/ai.ts.

import "server-only";

import type { AiProvider } from "@/lib/ai/types";

export const aiProvider: AiProvider | null = null;
