// Run the queue after the answer has gone (app-business-core issue 786; Matt Murphy #176:
// "return the confirmation the moment the payment succeeds; everything else goes into a
// queue"). Next.js `after` runs the work once the response is sent, inside the same server
// function, so the person never waits for it — and a failure in it cannot change the answer
// they already have.
//
// Outside a request (a script, a unit test) there is no "after": nothing is started here,
// and the job waits for the next run of the queue (the next request's after-work, the daily
// sweep, or a test calling runDueJobs itself).

import "server-only";

import { after } from "next/server";
import type { AppDatabase } from "@/lib/users";

let scheduledHook: ((db: AppDatabase) => void) | null = null;

/** Tests see what would have been scheduled. */
export function __onScheduleForTests(hook: ((db: AppDatabase) => void) | null): void {
  scheduledHook = hook;
}

/** Ask for one run of the queue once this request's answer has been sent. Never throws. */
export function scheduleQueueRun(db: AppDatabase): void {
  if (scheduledHook) {
    scheduledHook(db);
    return;
  }
  try {
    after(async () => {
      const { runDueJobs } = await import("@/lib/jobs/runner");
      await runDueJobs(db);
    });
  } catch {
    // Not inside a request: the job waits for the next run of the queue.
  }
}
