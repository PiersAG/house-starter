// "They get a notification when it's done" (app-business-core issue 786; Matt Murphy #256).
// When a job a person asked to be told about finishes, one email says so, with a link to
// the page the job kind names. The email itself goes through the queue, keyed by the job's
// id, so a second run of the same job never sends it twice.

import "server-only";

import { eq } from "drizzle-orm";
import { users } from "@/lib/schema";
import { jobDoneTemplate } from "@/lib/email/templates/jobs";
import { queueEmail } from "@/lib/jobs/email";
import { getAppName } from "@/lib/branding";
import { canonicalBaseUrl } from "@/lib/app-url";
import { logEvent } from "@/lib/observability/log";
import type { AppDatabase } from "@/lib/users";

export async function sendDoneNotice(
  db: AppDatabase,
  userId: string,
  jobId: string,
  notice: { what: string; path: string },
): Promise<void> {
  const rows = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1).all();
  const to = rows[0]?.email;
  if (!to) return; // the account has gone: nobody to tell
  let base: string;
  try {
    base = canonicalBaseUrl();
  } catch {
    logEvent({ level: "warn", event: "job.notice_skipped", fields: { job: jobId, reason: "no app address set" } });
    return;
  }
  await queueEmail(
    to,
    jobDoneTemplate,
    { appName: await getAppName(), what: notice.what, url: `${base}${notice.path}` },
    { db, key: `job-done:${jobId}`, userId },
  );
}
