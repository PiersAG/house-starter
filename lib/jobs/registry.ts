// The kinds of job the app knows (app-business-core issue 786). A job kind is registered
// once, by the module that defines it (lib/jobs/kinds.ts imports every one), with the code
// that does the work. The queue refuses a job of a kind nobody registered, so a typing
// mistake fails the request that made it, not silently hours later.

import "server-only";

import type { JsonObject } from "@/lib/jobs/seal";
import type { AppDatabase } from "@/lib/users";

export interface JobContext {
  /** The catalog database. */
  db: AppDatabase;
  /** The job's own id. */
  jobId: string;
  /** The account the job works for, when it has one. */
  userId: string | null;
  /** This try's number: 1 for the first run. */
  attempt: number;
  now: Date;
}

export interface JobKind<P extends JsonObject = JsonObject> {
  /** "email.send", "report.export", …: letters, digits, dots and dashes. */
  kind: string;
  /** Does the work. Throwing fails this try; PermanentJobError fails the job for good. */
  run(payload: P, ctx: JobContext): Promise<void>;
  /**
   * The longest this kind may run, in seconds. At most jobsConfig.maxRunSeconds: longer
   * work cannot run inside a Vercel function (Matt Murphy #277; spec §5).
   */
  maxRunSeconds: number;
  /**
   * How many jobs of this kind may run at once across every server — the queue's way of
   * spreading out expensive calls (an AI model, an outside API) instead of making them all
   * at once (Matt Murphy #278, #317).
   */
  concurrency: number;
  /** What the person is told when a job they asked for is done (Matt Murphy #256). */
  doneNotice?: { what: string; path: string };
}

/** A failure no retry can fix: the job fails for good at once. */
export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentJobError";
  }
}

export const JOB_KIND_NAME = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

const kinds = new Map<string, JobKind>();

/** Register a job kind. Registering one name twice is a programming error. */
export function registerJobKind<P extends JsonObject>(def: JobKind<P>): JobKind<P> {
  if (!JOB_KIND_NAME.test(def.kind)) throw new Error(`lib/jobs: "${def.kind}" is not a job kind name.`);
  if (kinds.has(def.kind) && kinds.get(def.kind) !== (def as unknown as JobKind)) {
    throw new Error(`lib/jobs: the job kind "${def.kind}" is registered twice.`);
  }
  if (!(def.concurrency >= 1) || !(def.maxRunSeconds > 0)) {
    throw new Error(`lib/jobs: the job kind "${def.kind}" needs a concurrency of at least 1 and a time limit.`);
  }
  kinds.set(def.kind, def as unknown as JobKind);
  return def;
}

/** The registered kind, or null. */
export function jobKind(name: string): JobKind | null {
  return kinds.get(name) ?? null;
}

/** Every registered kind (the config test reads their time limits). */
export function registeredJobKinds(): JobKind[] {
  return [...kinds.values()];
}
