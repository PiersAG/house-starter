// @vitest-environment node
//
// Asking the AI (app-business-core issue 1122): every ending is a reply a person can read, the
// cost is written down, and nothing is sent unless everything needed to cap it is in place.

import { describe, expect, it, vi } from "vitest";
import { AI_WORDS, askAi, setupProblem } from "@/lib/ai/ask";
import { AiCallNotCharged, type AiFeature, type AiProvider, type AiRequest } from "@/lib/ai/types";
import type { AiBudget, CapReached } from "@/lib/ai/spend";
import type { AiConfig } from "@/config/ai";
import { feature, ON, openBudget, provider, recordLines, said, service } from "./ai-fixture";

const WHO = { userId: "u1", tenantId: "t1" };

function setup(answer: AiProvider | null, over: { config?: AiConfig; budget?: AiBudget; feature?: AiFeature } = {}) {
  const open = openBudget();
  const report = vi.fn();
  const ask = (question = "Which is cheapest?") =>
    askAi(over.feature ?? feature, WHO, question, { budget: over.budget ?? open.budget, report, config: over.config ?? ON, provider: answer });
  return { ...open, report, ask };
}

describe("an ordinary question", () => {
  it("is answered, with the cost reserved first and then corrected", async () => {
    const seen: AiRequest[] = [];
    const t = setup(provider((r) => (seen.push(r), said(" The puppy class. "))));
    expect(await t.ask()).toEqual({ kind: "answer", text: "The puppy class." });
    expect(seen[0]).toMatchObject({ model: "test-model", maxOutputTokens: ON.limits.maxOutputTokens });
    expect(seen[0].instructions).toContain(feature.instructions);
    expect(seen[0].message).not.toContain(feature.instructions);
    expect(recordLines(seen[0].message)).toHaveLength(2);
    expect(t.reserved[0].records).toBe(2);
    expect(t.reserved[0].maxCostMicros).toBeGreaterThanOrEqual(t.settled[0]);
    expect(t.settled).toEqual([1000 * 3 + 100 * 15]);
    expect(t.report).not.toHaveBeenCalled();
  });

  it("says when the answer was cut at its length limit", async () => {
    const t = setup(provider(() => said("It starts with", "length")));
    expect(await t.ask()).toEqual({ kind: "answer", text: `It starts with\n\n${AI_WORDS.cut}` });
  });

  it("keeps the reservation when the provider reports no count", async () => {
    const t = setup(provider(() => ({ text: "Yes.", finish: "stop", usage: null })));
    expect((await t.ask()).kind).toBe("answer");
    expect(t.settled).toEqual([]);
  });

  it("the red-team test's 57,000-token question cannot happen: the request is cut to size", async () => {
    const seen: AiRequest[] = [];
    const big = { ...feature, loadContext: async () => Array.from({ length: 5000 }, (_, i) => service(`Service ${i} ${"and more ".repeat(20)}`)) };
    await setup(provider((r) => (seen.push(r), said("Ok."))), { feature: big }).ask();
    expect(seen[0].instructions.length + seen[0].message.length).toBeLessThanOrEqual(ON.limits.maxRequestChars);
  });
});

describe("a refusal is a reply, never an error", () => {
  it.each([
    ["the provider declined with words", said("I can't help with that.", "refused"), "I can't help with that."],
    ["the provider declined with none", said("", "refused"), AI_WORDS.declined],
    ["an empty answer", said("  "), AI_WORDS.declined],
  ])("%s", async (_how, completion, text) => {
    const t = setup(provider(() => completion));
    expect(await t.ask()).toEqual({ kind: "refused", text });
    expect(t.report).not.toHaveBeenCalled();
  });

  it.each([
    ["the instructions", (r: AiRequest) => r.instructions, AI_WORDS.confidential, "instructions"],
    ["a key", () => `password: ${"x1".repeat(8)}`, AI_WORDS.secret, "secret"],
    ["an export", (r: AiRequest) => Array(40).fill(recordLines(r.message)[0]).join("\n"), AI_WORDS.tooMuch, "too_many_rows"],
  ])("an answer holding %s is withheld and the team is told, without the text", async (_what, answer, text, why) => {
    const t = setup(provider((r) => said(answer(r))));
    expect(await t.ask()).toEqual({ kind: "refused", text });
    expect(t.report).toHaveBeenCalledExactlyOnceWith(`AI answer withheld (${why}) in feature "service-help"`);
    expect(t.settled).toHaveLength(1);
  });
});

describe("a cap is a reply, and nothing is sent", () => {
  it.each([
    ["user_day", AI_WORDS.day, false],
    ["user_records", AI_WORDS.day, false],
    ["user_month", AI_WORDS.month, false],
    ["app_day", AI_WORDS.appDay, true],
  ] as [CapReached, string, boolean][])("%s", async (cap, text, told) => {
    const complete = vi.fn();
    const budget: AiBudget = { reserve: async () => cap, settle: async () => undefined };
    const t = setup({ complete }, { budget });
    expect(await t.ask()).toEqual({ kind: "limit", text });
    expect(complete).not.toHaveBeenCalled();
    expect(t.report).toHaveBeenCalledTimes(told ? 1 : 0);
  });
});

describe("a fault is a reply, and the team is told", () => {
  const away = { kind: "unavailable", text: AI_WORDS.unavailable };

  it("the provider fails: the reservation stands, because it may have been charged", async () => {
    const t = setup(provider(() => Promise.reject(new Error("connection reset"))));
    expect(await t.ask()).toEqual(away);
    expect(t.settled).toEqual([]);
    expect(t.report).toHaveBeenCalledWith(expect.stringContaining("service-help"), expect.any(Error));
  });

  it("the provider says it was not charged: the room is given back", async () => {
    const t = setup(provider(() => Promise.reject(new AiCallNotCharged("overloaded"))));
    expect(await t.ask()).toEqual(away);
    expect(t.settled).toEqual([0]);
  });

  it("the provider never answers: given up after the time limit", async () => {
    let signal: AbortSignal | undefined;
    const config = { ...ON, limits: { ...ON.limits, timeoutSeconds: 0.02 } };
    const t = setup(provider((r) => ((signal = r.signal), new Promise(() => undefined))), { config });
    expect(await t.ask()).toEqual(away);
    expect(signal?.aborted).toBe(true);
    expect(t.report.mock.calls[0][1].message).toMatch(/did not answer within 0.02 seconds/);
  });

  it("a feature sends a column it may not: nothing is sent or spent", async () => {
    const complete = vi.fn();
    const leaky = { ...feature, loadContext: async () => [{ table: "users", values: { email: "a@example.com" } }] };
    const t = setup({ complete }, { feature: leaky });
    expect(await t.ask()).toEqual(away);
    expect(complete).not.toHaveBeenCalled();
    expect(t.reserved).toEqual([]);
  });
});

describe("nothing is asked until everything is in place", () => {
  const ready = provider(() => said("Yes."));
  it.each([
    ["switched off", { ...ON, enabled: false }, ready, /switched off/],
    ["no provider", ON, null, /no AI provider/],
    ["no model", { ...ON, model: "" }, ready, /no AI model/],
    ["no prices, so no cap could hold", { ...ON, usdPerMillionOutputTokens: 0 }, ready, /prices are not set/],
  ])("%s", async (_why, config, p, reason) => {
    expect(setupProblem(config, p)).toMatch(reason);
    const t = setup(p, { config });
    expect((await t.ask()).kind).toBe("unavailable");
    expect(t.report).toHaveBeenCalledWith(expect.stringMatching(reason));
    expect(t.reserved).toEqual([]);
  });

  it("a feature built wrongly", async () => {
    const t = setup(ready, { feature: { ...feature, fields: ["users.email"] } });
    expect((await t.ask()).kind).toBe("unavailable");
    expect(t.reserved).toEqual([]);
  });

  it("the template's own settings and provider, when a caller passes none", async () => {
    const report = vi.fn();
    const reply = await askAi(feature, WHO, "?", { budget: openBudget().budget, report });
    expect(reply.kind).toBe("unavailable");
    expect(report).toHaveBeenCalledOnce();
  });
});
