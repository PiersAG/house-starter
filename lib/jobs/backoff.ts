// When a failed job is tried again (app-business-core issue 786; Matt Murphy #256: "if it
// fails it retries with exponential backoff"). Pure, so it is tested without a clock.

import type { JobsConfig } from "@/config/jobs";

/**
 * Seconds to wait after the `attempt`-th try failed: `retryBaseSeconds` after the first,
 * doubling each time, never more than `retryMaxSeconds`. The second half of each wait is
 * random ("equal jitter"), so jobs that failed together — an email provider outage — do
 * not all come back at the same second and fail together again.
 */
export function retryDelaySeconds(
  attempt: number,
  config: Pick<JobsConfig, "retryBaseSeconds" | "retryMaxSeconds">,
  random: () => number = Math.random,
): number {
  const n = Math.max(1, Math.floor(attempt));
  const full = Math.min(config.retryMaxSeconds, config.retryBaseSeconds * 2 ** (n - 1));
  const half = full / 2;
  const r = Math.min(Math.max(random(), 0), 1);
  return Math.max(1, Math.round(half + r * half));
}
