// What may be put in front of the AI (app-business-core issue 1122: "Never put secrets or
// personal data in the AI's context").
//
// DENY BY DEFAULT. A feature names every "table.column" it sends. A column is allowed only when
// the app's own records say it is safe: config/data-classification.ts does not class it secret
// or internal, and config/personal-data.ts lists it under that table's `notPersonal` (or it is
// classed public). Anything else is an error, at the feature's test and again on every question.
// Free text is then scrubbed of emails, phone and card numbers, ids and keys
// (lib/observability/sentry-scrub.ts), and so is the question itself.
//
// LIMIT, RECORDED RATHER THAN HIDDEN: a pattern cannot recognise a person's name typed into a
// free-text column. A column people write about other people in is personal data in
// config/personal-data.ts, and so can never be sent.

import "server-only";

import { randomBytes } from "node:crypto";
import { DATA_CLASSIFICATION, type ColumnClass } from "@/config/data-classification";
import { PERSONAL_DATA_MAP } from "@/config/personal-data";
import type { AiLimits } from "@/config/ai";
import type { AiContextRecord, AiFeature } from "@/lib/ai/types";
import { scrubIdentifiers } from "@/lib/observability/sentry-scrub";

/** A feature built wrongly: the builder's mistake, never the person's. */
export class AiFeatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiFeatureError";
  }
}

/** Why "table.column" may not reach the AI, or null when it may. */
export function fieldProblem(
  field: string,
  classes: Record<string, Record<string, ColumnClass>> = DATA_CLASSIFICATION,
  people: Record<string, { personal: string[]; notPersonal?: Record<string, string> }> = PERSONAL_DATA_MAP,
): string | null {
  const [table, column, extra] = field.split(".");
  const entry = table && column && extra === undefined ? classes[table]?.[column] : undefined;
  if (!entry) return `"${field}" is not a "table.column" listed in config/data-classification.ts`;
  if (entry.class === "secret" || entry.class === "internal") return `"${field}" is ${entry.class}: it never reaches the AI`;
  if (people[table]?.personal.includes(column)) return `"${field}" is personal data (config/personal-data.ts): it never reaches the AI`;
  if (entry.class !== "public" && !people[table]?.notPersonal?.[column]) {
    return `"${field}" is not recorded as not personal (config/personal-data.ts notPersonal): say why it is safe there first`;
  }
  return null;
}

/** Everything wrong with a feature's definition, in plain words; empty when it is sound. */
export function featureProblems(feature: AiFeature): string[] {
  const problems: string[] = [];
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(feature.name)) problems.push("its name must be lower-case letters, digits and dashes");
  for (const key of ["purpose", "instructions", "sampleQuestion"] as const) {
    if (!feature[key].trim()) problems.push(`its ${key} is empty`);
  }
  if (scrubIdentifiers(feature.instructions) !== feature.instructions) {
    problems.push("its instructions hold something that looks like a key, an id or a person's details");
  }
  for (const field of feature.fields) {
    const problem = fieldProblem(field);
    if (problem) problems.push(problem);
  }
  if (!feature.sampleRecords.some((r) => Object.values(r.values).some((v) => typeof v === "string"))) {
    problems.push("its sampleRecords need a text value, for the test set to plant an attack in");
  }
  for (const record of feature.sampleRecords) {
    for (const column of Object.keys(record.values)) {
      if (!feature.fields.includes(`${record.table}.${column}`)) problems.push(`its sampleRecords use "${record.table}.${column}", which is not in its fields`);
    }
  }
  return problems.map((p) => `AI feature "${feature.name}": ${p}`);
}

function safeRecord(feature: AiFeature, record: AiContextRecord): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(record.values)) {
    const field = `${record.table}.${column}`;
    const problem = feature.fields.includes(field) ? fieldProblem(field) : `"${field}" is not in the feature's fields`;
    if (problem) throw new AiFeatureError(`AI feature "${feature.name}": ${problem}`);
    values[column] = typeof value === "string" ? scrubIdentifiers(value) : value;
  }
  return { kind: record.table, ...values };
}

export interface AiMessage {
  text: string;
  /** How many records went in. */
  records: number;
}

/**
 * The user's message: the records, then the question, each inside a mark no one can guess, so
 * text in a record cannot close its own box and pose as ours. Records past the record limit or
 * the room left are dropped, and the AI is told the list is partial.
 */
export function buildMessage(
  feature: AiFeature,
  records: readonly AiContextRecord[],
  question: string,
  limits: Pick<AiLimits, "maxContextRecords" | "maxRequestChars">,
  instructionChars: number,
  mark: string = randomBytes(8).toString("hex"),
): AiMessage {
  const asked = `<question-${mark}>\n${scrubIdentifiers(question)}\n</question-${mark}>`;
  const partial = "Only some of the app's records are shown. Do not guess at the rest.";
  // Room for the records, their marks and the note.
  let room = limits.maxRequestChars - instructionChars - asked.length - partial.length - 2 * mark.length - 40;
  if (room < 0) throw new AiFeatureError(`AI feature "${feature.name}": its instructions leave no room for a question (config/ai.ts maxRequestChars)`);
  const lines: string[] = [];
  for (const record of records.slice(0, limits.maxContextRecords)) {
    const line = JSON.stringify(safeRecord(feature, record));
    if (line.length + 1 > room) break;
    room -= line.length + 1;
    lines.push(line);
  }
  const text = [
    `<records-${mark}>`,
    ...lines,
    `</records-${mark}>`,
    ...(lines.length < records.length ? [partial] : []),
    asked,
  ].join("\n");
  return { text, records: lines.length };
}
