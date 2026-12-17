// Asking the app's AI from a page (app-business-core issue 1122). Always gives back an AiReply
// with words to show — a refusal, a limit, a signed-out page and a lost connection included —
// so a page never has to fall back to "Something went wrong". Browser-safe.

import type { AiReply } from "@/lib/ai/types";

const KINDS: readonly string[] = ["answer", "refused", "limit", "unavailable"];

export async function askFeature(feature: string, question: string, csrfToken: string): Promise<AiReply> {
  try {
    const response = await fetch(`/api/ai/${encodeURIComponent(feature)}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
      body: JSON.stringify({ question }),
    });
    const body = (await response.json()) as Partial<AiReply> & { error?: unknown };
    if (KINDS.includes(body.kind ?? "") && typeof body.text === "string" && body.text) return body as AiReply;
    if (response.status === 429) return { kind: "limit", text: "You're asking very quickly. Please wait a minute and try again." };
    if (typeof body.error === "string" && body.error) return { kind: "unavailable", text: body.error };
  } catch {
    // No connection, or an answer that is not ours: said below in plain words.
  }
  return { kind: "unavailable", text: "We couldn't reach the app. Check your connection and try again." };
}
