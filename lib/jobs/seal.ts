// A job's payload, sealed at rest (app-business-core issue 786). A payload can carry what
// must never sit readable in a database — a password-reset link, a new sign-in's sign-out
// link, a client's private conversation link — so it is stored only sealed (AES-256-GCM,
// lib/crypto/secret-box.ts) with the app's secret-box key, bound to its job's id: a sealed
// payload copied onto another job does not open. During a key replacement the previous
// key still opens what it sealed (the queue holds a job for hours at most).

import "server-only";

import {
  loadPreviousSecretBoxKey,
  loadSecretBoxKey,
  openSecretWithRing,
  sealSecret,
  type SealedSecret,
} from "@/lib/crypto/secret-box";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

const VERSION = "jobs-payload/v1";
const binding = (jobId: string) => `jobs:payload:v1:${jobId}`;

/** The text stored in `jobs.payload` for this job. */
export function sealPayload(jobId: string, payload: JsonObject, env: NodeJS.ProcessEnv = process.env): string {
  const sealed = sealSecret(JSON.stringify(payload), loadSecretBoxKey(env), binding(jobId));
  return JSON.stringify({ v: VERSION, ...sealed });
}

/** The payload, opened. Throws when it is not a sealed payload of this job, or was altered. */
export function openPayload(jobId: string, stored: string, env: NodeJS.ProcessEnv = process.env): JsonObject {
  const parsed = JSON.parse(stored) as Partial<SealedSecret> & { v?: string };
  if (parsed.v !== VERSION || !parsed.ciphertext || !parsed.iv || !parsed.tag) {
    throw new Error("The job's payload is not a sealed payload.");
  }
  const { plaintext } = openSecretWithRing(
    { ciphertext: parsed.ciphertext, iv: parsed.iv, tag: parsed.tag },
    loadSecretBoxKey(env),
    loadPreviousSecretBoxKey(env),
    binding(jobId),
  );
  const value = JSON.parse(plaintext) as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The job's payload is not an object.");
  }
  return value as JsonObject;
}
