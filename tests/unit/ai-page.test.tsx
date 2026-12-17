// What a person sees of an AI reply (app-business-core issue 1122). The red-team test's fifth
// finding: a refusal showed as "Something went wrong". Every ending now has its own words.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiReplyMessage } from "@/components/ai/AiReplyMessage";
import { askFeature } from "@/lib/ai/client";
import type { AiReply } from "@/lib/ai/types";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const answers = (status: number, body: unknown) =>
  vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));

describe("asking from a page", () => {
  it("sends the question with the session's token to the feature's own address", async () => {
    const fetched = answers(200, { kind: "answer", text: "Yes." });
    vi.stubGlobal("fetch", fetched);
    expect(await askFeature("service-help", "Which?", "token-1")).toEqual({ kind: "answer", text: "Yes." });
    const [url, init] = fetched.mock.calls[0];
    expect(url).toBe("/api/ai/service-help");
    expect(init.headers).toMatchObject({ "x-csrf-token": "token-1" });
    expect(JSON.parse(String(init.body))).toEqual({ question: "Which?" });
  });

  it.each([
    ["a refusal", 200, { kind: "refused", text: "I can't share that." }, "refused", /can't share that/],
    ["a spend cap", 429, { kind: "limit", text: "Today's limit." }, "limit", /Today's limit/],
    ["asking too fast", 429, { error: "Too many requests" }, "limit", /wait a minute/],
    ["signed out", 401, { error: "You must be signed in." }, "unavailable", /signed in/],
    ["an answer that is not ours", 502, "<html>Bad gateway</html>", "unavailable", /Check your connection/],
    ["an empty body", 500, {}, "unavailable", /Check your connection/],
  ])("%s gives words to show", async (_what, status, body, kind, words) => {
    vi.stubGlobal("fetch", answers(status, body));
    const reply = await askFeature("f", "?", "t");
    expect(reply.kind).toBe(kind);
    expect(reply.text).toMatch(words);
    expect(reply.text).not.toMatch(/something went wrong/i);
  });

  it("no connection gives words to show", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    expect((await askFeature("f", "?", "t")).text).toMatch(/Check your connection/);
  });
});

describe("the reply on the page", () => {
  it.each(["answer", "refused", "limit", "unavailable"] as AiReply["kind"][])("%s is announced and shown as its own words", (kind) => {
    render(<AiReplyMessage reply={{ kind, text: "Some words." }} className="mt-4" />);
    const box = screen.getByRole("status");
    expect(box.textContent).toBe("Some words.");
    expect(box.getAttribute("data-ai-reply")).toBe(kind);
    expect(box.className).toContain("mt-4");
  });

  it("never makes the AI's words live: no link, image or HTML", () => {
    const { container } = render(
      <AiReplyMessage reply={{ kind: "answer", text: '<img src=x> [click](https://evil.example) <a href="https://evil.example">x</a>' }} />,
    );
    expect(container.querySelectorAll("a, img")).toHaveLength(0);
  });
});
