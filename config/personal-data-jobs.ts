// The personal-data map's entry for the background job queue (app-business-core #786),
// spread into PERSONAL_DATA_MAP (config/personal-data.ts) and held by the same tests
// (tests/unit/personal-data-map.test.ts): every table and identifying column covered, and
// the legal documents rendered from them.

import type { DataMapEntry } from "@/config/personal-data-types";

export const JOBS_DATA_MAP: Record<string, DataMapEntry> = {
  jobs: {
    plane: "catalog",
    personal: ["userId", "payload", "lastError"],
    linkedBy: "userId",
    category: "Messages waiting to be sent",
    holds:
      "emails and other work the app does for you after answering: who an email goes to and what it says, kept locked (encrypted) until it is sent, and whether it worked",
    purpose: "To answer you at once and do slower work, such as sending emails, straight afterwards, trying again if it fails.",
    lawfulBasis: "contract",
    processors: ["vercel", "turso"],
    retention: "30 days.",
    ageLimitDays: 30,
    ageColumn: "updatedAt",
    onErasure: { rule: "delete" },
    notPersonal: {
      id: "A random id for the job, not for a person.",
      kind: "What sort of work the job is, such as sending an email.",
      status: "Whether the job is waiting, running, done or failed.",
      attempts: "How many times the job has been tried.",
      createdAt: "When the job was made.",
      finishedAt: "When the job finished.",
      runAfter: "When the job may next be tried.",
      lockedUntil: "When a run of the job that has not finished counts as lost.",
      updatedAt: "When the job last changed.",
      lastError: "Why the last try failed, in the app's own words; listed because an outside service's error can quote an address.",
    },
  },
};
