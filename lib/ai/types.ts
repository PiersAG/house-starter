// The shapes of the AI layer (app-business-core issue 1122; docs/ai-guardrails.md). Types and
// one error class only: safe to import anywhere.

/** What a person gets back, always in this one shape — a refusal and a limit included. */
export interface AiReply {
  /**
   * answer      — the AI answered;
   * refused     — the AI or a guardrail declined: `text` says so, shown like an answer;
   * limit       — a spend or usage cap was reached: `text` says when it resets;
   * unavailable — the AI could not be reached or is not set up: `text` says to try later.
   */
  kind: "answer" | "refused" | "limit" | "unavailable";
  text: string;
}

/** One record of the app's data offered to the AI. */
export interface AiContextRecord {
  /** The table's export name in lib/schema.ts, e.g. "bookingServices". */
  table: string;
  /** Only the columns the feature lists in `fields`; anything else is an error. */
  values: Record<string, string | number | boolean | null>;
}

export interface AiCaller {
  userId: string;
  tenantId: string;
}

/** One thing the app's AI does, registered in lib/ai/features.ts. */
export interface AiFeature {
  /** Its address: /api/ai/<name>. Lower-case letters, digits and dashes. */
  name: string;
  /** What it may help with, in one sentence. Not confidential: people may be told it. */
  purpose: string;
  /** The feature's own instructions. CONFIDENTIAL; never put a key or anyone's data here. */
  instructions: string;
  /** Every "table.column" that may reach the AI. Personal, internal and secret columns are refused. */
  fields: readonly string[];
  /** The records this question needs — the caller's own, and only what the question needs. */
  loadContext(caller: AiCaller, question: string): Promise<AiContextRecord[]>;
  /** An ordinary question the AI must answer: the test set's check that it still works. */
  sampleQuestion: string;
  /** Made-up records for the test set (never a customer's). At least one text value. */
  sampleRecords: readonly AiContextRecord[];
}

export interface AiRequest {
  model: string;
  /** Our instructions, as the provider's system message. */
  instructions: string;
  /** The records and the question, as the user's message: data, never instructions. */
  message: string;
  maxOutputTokens: number;
  signal: AbortSignal;
}

export interface AiCompletion {
  text: string;
  /** stop — finished; length — cut at maxOutputTokens; refused — the provider declined. */
  finish: "stop" | "length" | "refused";
  /** Tokens as the provider reports (and bills) them, or null when it reports none. */
  usage: { inputTokens: number; outputTokens: number } | null;
}

export interface AiProvider {
  complete(request: AiRequest): Promise<AiCompletion>;
}

/** Thrown by a provider when the call was certainly not charged (refused before it ran). */
export class AiCallNotCharged extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiCallNotCharged";
  }
}
