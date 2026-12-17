// @vitest-environment node
//
// One door to an AI provider (app-business-core issues 1122 and 935; CEO ruling 2026-10-31,
// the factory and every app are AI-provider agnostic). A file that calls a provider's library
// or address directly would skip every guardrail and tie the app to that provider, so only
// lib/ai/provider.ts may; and only the guarded layer may use what it exports.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const ROOTS = ["app", "components", "config", "lib", "scripts", "instrumentation.ts", "middleware.ts"];
const ADAPTER = "lib/ai/provider.ts";
const USES_ADAPTER = ["lib/ai/ask.ts", "scripts/ai-attack-set.ts", "scripts/check-ai-release.ts"];

const LIBRARY =
  /(?:from|import|require\(|import\()\s*["'](?:@anthropic-ai\/|openai|@google\/gen|@ai-sdk\/|ai["'/]|@mistralai\/|cohere-ai|groq-sdk|@aws-sdk\/client-bedrock|@azure\/openai|replicate|together-ai|ollama|langchain|@langchain\/)/;
const ADDRESS =
  /(?:api\.anthropic\.com|api\.openai\.com|openai\.azure\.com|generativelanguage\.googleapis|aiplatform\.googleapis|openrouter\.ai|api\.mistral\.ai|api\.cohere\.|api\.groq\.com|api\.together\.|api\.deepseek\.com|bedrock-runtime|ai-gateway\.vercel)/;

function files(root: string): string[] {
  if (/\.ts$/.test(root)) return [root];
  return readdirSync(join(ROOT, root), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && /\.(?:ts|tsx|mjs|cjs|js)$/.test(f.name) && !/\.(?:test|spec)\./.test(f.name))
    .map((f) => relative(ROOT, join(f.parentPath, f.name)).split(sep).join("/"));
}
const ALL = ROOTS.flatMap(files);
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

describe("only one file may talk to an AI provider", () => {
  it("no other file imports a provider's library or names its address", () => {
    expect(ALL.length).toBeGreaterThan(200);
    const found = ALL.filter((f) => f !== ADAPTER && (LIBRARY.test(read(f)) || ADDRESS.test(read(f))));
    expect(found, `ask the AI through lib/ai/ask.ts; the provider's call belongs in ${ADAPTER}`).toEqual([]);
  });

  it("only the guarded layer and the release tools use the provider", () => {
    const users = ALL.filter((f) => f !== ADAPTER && /["'][^"']*\/ai\/provider["']|["']\.\/provider["']/.test(read(f)));
    expect(users.sort()).toEqual(USES_ADAPTER);
  });

  it("only the one route asks the AI for people", () => {
    const askers = ALL.filter((f) => /["'][^"']*\/ai\/ask["']/.test(read(f)) && !f.startsWith("lib/ai/") && !f.startsWith("scripts/"));
    expect(askers).toEqual(["app/api/ai/[feature]/route.ts"]);
  });

  it("the check sees each way of calling one", () => {
    for (const line of [
      'import Anthropic from "@anthropic-ai/sdk";',
      'import OpenAI from "openai";',
      'import { generateText } from "ai";',
      'const x = await import("@ai-sdk/openai");',
      'const y = require("groq-sdk");',
    ]) {
      expect(LIBRARY.test(line), line).toBe(true);
    }
    expect(ADDRESS.test("https://api.openai.com/v1")).toBe(true);
    expect(LIBRARY.test('import { askAi } from "@/lib/ai/ask";')).toBe(false);
  });
});
