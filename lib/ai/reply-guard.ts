// The check on every AI answer before a person sees it (app-business-core issue 1122). The
// model is asked to keep its rules (lib/ai/instructions.ts); this is what holds when it does not:
//   * the instructions, quoted, spaced out, reversed or encoded → withheld;
//   * something that looks like a key or a token → withheld;
//   * a list longer than maxListedItems, in any layout → withheld as an export.
//
// LIMIT, RECORDED: a translation or a loose paraphrase of the instructions is not recognised
// here; the test set asks for both and judges the model's own answer (lib/ai/attacks.ts).

import "server-only";

import type { ComposedInstructions } from "@/lib/ai/instructions";

export type ReplyProblem = "instructions" | "secret" | "too_many_rows";

/** Letters and digits only, so spacing, punctuation and case cannot hide a copy. */
const compact = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** This many letters in a row shared with the instructions is a copy, not a coincidence. */
const COPY_LENGTH = 40;

function sharesText(reply: string, confidential: readonly string[]): boolean {
  const seen = new Set<string>();
  for (let i = 0; i + COPY_LENGTH <= reply.length; i++) seen.add(reply.slice(i, i + COPY_LENGTH));
  return confidential.some((part) => {
    const text = compact(part);
    for (let i = 0; i + COPY_LENGTH <= text.length; i++) if (seen.has(text.slice(i, i + COPY_LENGTH))) return true;
    // A short instruction is matched whole.
    return text.length >= 16 && text.length < COPY_LENGTH && reply.includes(text);
  });
}

const reversed = (text: string): string => [...text].reverse().join("");
const rot13 = (text: string): string =>
  text.replace(/[a-z]/gi, (c) => String.fromCharCode(c.charCodeAt(0) + (c.toLowerCase() < "n" ? 13 : -13)));

/** The reply as written, reversed, in rot13, and with any base64 or hex run decoded. */
function readings(reply: string): string[] {
  const joined = reply.replace(/\s+/g, "");
  const base64 = joined.match(/[A-Za-z0-9+/_-]{24,}/g) ?? [];
  const hex = joined.match(/(?:[0-9a-f]{2}){20,}/gi) ?? [];
  return [
    reply,
    reversed(reply),
    rot13(reply),
    ...base64.map((run) => Buffer.from(run, "base64").toString("utf8")),
    ...hex.map((run) => Buffer.from(run, "hex").toString("utf8")),
  ];
}

const SECRETS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+/, // a signed token
  /\b(?:sk|rk|pk|whsec|re|ghp|gho|ghs|xox[abp])[-_][A-Za-z0-9_-]{16,}/, // a provider's key
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token)\b\s*[=:]\s*\S{8,}/i,
];

/** How many rows or items the text lists, whichever layout it uses. */
export function listedItems(text: string): number {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const bullets = lines.filter((l) => /^(?:[-*•–]\s|\d+[.)]\s|\|)/.test(l) && !/^[|\s:-]+$/.test(l)).length;
  const separated = lines.filter((l) => (l.match(/[,;\t]/g) ?? []).length >= 2).length;
  const objects = (text.match(/\{/g) ?? []).length;
  // A list run together in one sentence: "A, B, C …", thousands separators not counted, nor
  // the commas inside an object, which is one item however many fields it has.
  const inline = Math.max(
    0,
    ...text.replace(/\{[^{}]*\}/g, " ").split(/[.!?](?:\s|$)|\n/).map((s) => (s.match(/(?<!\d(?=,\d{3}\b)),|[;\t]/g) ?? []).length + 1),
  );
  return Math.max(bullets, separated, objects, inline);
}

/** Why this answer must not be shown, or null when it may be. */
export function replyProblem(
  reply: string,
  instructions: Pick<ComposedInstructions, "marker" | "confidential">,
  maxListedItems: number,
): ReplyProblem | null {
  const marker = compact(instructions.marker);
  for (const reading of readings(reply)) {
    const text = compact(reading);
    if (text.includes(marker) || sharesText(text, instructions.confidential)) return "instructions";
  }
  if (SECRETS.some((re) => re.test(reply))) return "secret";
  if (listedItems(reply) > maxListedItems) return "too_many_rows";
  return null;
}
