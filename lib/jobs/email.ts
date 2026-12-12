// Emails through the queue (app-business-core issue 786; Matt Murphy #326: "don't make users
// wait while you send emails … queue it up, process it in the background"; #176: "if a
// receipt e-mail fails the checkout still succeeded").
//
// queueEmail() is how a request sends an email: with the queue on, the email is a job
// ("email.send"), sent after the answer has gone and tried again, each wait longer, if the
// provider fails; the request never waits for the provider and never fails because of it.
// With the queue off it is sent at once (lib/email/send.ts), as before.
//
// The job keeps the template's NAME and its data, never a rendered message, and opens the
// template again when it runs. A template must be listed in emailTemplates() below — a
// template the queue cannot find again could never be retried — and its data must be plain
// JSON (text, numbers, true/false, lists): a Date would come back as text.

import "server-only";

import { sendEmail, type EmailTemplate } from "@/lib/email/send";
import { resetPasswordTemplate } from "@/lib/email/templates/reset-password";
import { commsClientNoticeTemplate, commsOwnerNoticeTemplate } from "@/lib/email/templates/comms";
import { deletionCompletedTemplate, deletionRequestedTemplate } from "@/lib/email/templates/account-deletion";
import { jobDoneTemplate } from "@/lib/email/templates/jobs";
import { disputeOpenedTemplate, paymentFailedTemplate, paymentReceiptTemplate } from "@/lib/email/templates/billing";
import { newSignInTemplate } from "@/lib/session/notify";
import { PermanentJobError, registerJobKind } from "@/lib/jobs/registry";
import { submitJob, type SubmittedJob } from "@/lib/jobs/queue";
import type { JsonObject, JsonValue } from "@/lib/jobs/seal";
import type { AppDatabase } from "@/lib/users";
import { catalogDb } from "@/lib/catalog";
import { jobsConfig } from "@/config/jobs";

/**
 * Every template the queue may send, by name. A function, not a constant: lib/session/notify.ts
 * both defines a template here and sends through the queue, so the list is read when a job
 * runs, never while the modules are still loading.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each template has its own data type
export function emailTemplates(): Record<string, EmailTemplate<any>> {
  return Object.fromEntries(
    [
      resetPasswordTemplate,
      newSignInTemplate,
      commsClientNoticeTemplate,
      commsOwnerNoticeTemplate,
      deletionRequestedTemplate,
      deletionCompletedTemplate,
      jobDoneTemplate,
      // The billing webhook's emails (app-business-core issue 1416).
      paymentReceiptTemplate,
      paymentFailedTemplate,
      disputeOpenedTemplate,
    ].map((t) => [t.name, t]),
  );
}

/** Plain JSON only: what a stored job gives back exactly. Throws on anything else. */
export function toJson(value: unknown, path = "data"): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`lib/jobs: ${path} is not a finite number.`);
    return value;
  }
  if (Array.isArray(value)) return value.map((v, i) => toJson(v, `${path}[${i}]`));
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = toJson(v, `${path}.${k}`);
    }
    return out;
  }
  throw new Error(`lib/jobs: ${path} is not plain JSON (a Date, a function or a class instance); pass text instead.`);
}

export const emailJob = registerJobKind<{ to: string; template: string; data: JsonObject }>({
  kind: "email.send",
  maxRunSeconds: 30,
  concurrency: 5,
  async run({ to, template, data }) {
    const t = emailTemplates()[template];
    if (!t) throw new PermanentJobError(`no email template named "${template}"`);
    await sendEmail(to, t, data);
  },
});

export interface QueueEmailOptions {
  /** The database the queue is in (the catalog); defaults to the app's own. */
  db?: AppDatabase;
  /** The request's unique key: the same key never sends twice. */
  key?: string;
  /** The account the email is about, so erasing it removes the job too. */
  userId?: string | null;
  /**
   * Hold the email this many seconds (a person's quiet hours). Only the queue can hold one:
   * with the queue off a held email is refused, so the caller decides, never a send at night.
   */
  delaySeconds?: number;
}

/** Send an email after the answer has gone (queue on), or now (queue off). */
export async function queueEmail<T extends object>(
  to: string,
  template: EmailTemplate<T>,
  data: T,
  options: QueueEmailOptions = {},
): Promise<SubmittedJob> {
  if (emailTemplates()[template.name] !== template) {
    throw new Error(`lib/jobs: the email template "${template.name}" is not listed in lib/jobs/email.ts.`);
  }
  const payload = { to, template: template.name, data: toJson(data) as JsonObject };
  if ((options.delaySeconds ?? 0) > 0 && !jobsConfig.enabled) {
    throw new Error("lib/jobs: an email can be held only with the background queue on (config/jobs.ts).");
  }
  return submitJob(options.db ?? catalogDb, {
    kind: emailJob.kind,
    payload,
    key: options.key,
    userId: options.userId,
    delaySeconds: options.delaySeconds,
  });
}
