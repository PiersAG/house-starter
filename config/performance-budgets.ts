// Front-end performance budgets (app-business-core issue 765; Matt Murphy #297:
// "performance optimization for slow connections state management that doesn't leak
// memory", "animation performance bundle size optimization"). Every app built from the
// template inherits them; a page that goes over fails CI.
//
// MEASURED, THEN GIVEN ROOM. Each figure below starts from what the template measured
// on 2026-12-12 (noted beside it) and leaves room for an app's own screens, so a normal
// feature fits and a heavy one (a whole charting or editor library on every page, an
// unoptimised image as the main content, an effect that leaks) does not. Raising a
// budget is a decision recorded with its reason here, never a quiet edit: the budget is
// what a customer on a slow phone pays for in seconds.
//
// HELD BY:
//   BUNDLE_BUDGETS  scripts/check-bundle-size.ts, on the built app, in the correctness
//                   gate (CI step "Every page within its download budget").
//   vitalsBudgetFor tests/awkward/performance.spec.ts, in the Chromium projects, one of
//                   them on the slow connection (tests/support/slow-device.ts).
//   MEMORY_BUDGET   the same spec's memory test.

const KB = 1024;

/** What a page's first load may download, compressed, in bytes. */
export const BUNDLE_BUDGETS = {
  // Shared start-up scripts every page loads (React, Next.js's router): 100.4 kB.
  sharedJsBytes: 120 * KB,
  // All scripts a page's first load needs: 119.5 kB on the template's largest page (a
  // signed-in page with its layout; 149.3 kB before the "More" menu's library was made
  // to load only when there is a "More" menu). At the slow connection's 50 kB a second
  // the budget is about 3 seconds of download before the page can respond.
  pageJsBytes: 160 * KB,
  // A page's scripts beyond the shared ones (its layouts and its own code): 19.1 kB.
  pageOwnJsBytes: 64 * KB,
  // Style sheets: 8.2 kB on every page.
  pageCssBytes: 32 * KB,
} as const;

/** One page's measurements in the browser. */
export type Vitals = {
  /** Largest Contentful Paint: when the page's main content appeared, ms after the start. */
  lcpMs: number;
  /** Cumulative Layout Shift: how much the page jumped while loading (0 is none). */
  cls: number;
  /** Interaction to Next Paint: the slowest answer to a tap or key press, in ms. */
  inpMs: number;
  /** Everything the page downloaded on a first visit, compressed, in bytes. */
  transferBytes: number;
};

/**
 * On an ordinary connection: Google's "good" thresholds for the Core Web Vitals
 * (web.dev/articles/vitals: LCP 2.5 s, INP 200 ms, CLS 0.1).
 */
export const VITALS_BUDGET: Vitals = {
  lcpMs: 2500,
  cls: 0.1,
  inpMs: 200,
  // A first visit downloaded 154–156 kB (page, scripts, styles, font).
  transferBytes: 256 * KB,
};

/**
 * On the slow connection (2 s a round trip, 50 kB a second, processor slowed four
 * times — tests/support/slow-device.ts). The page cannot appear before a few round
 * trips, so its time budget is the round trips the template measured plus room; how
 * much it jumps is held to the same 0.1, and typing to Google's "needs improvement"
 * edge (500 ms) on a processor four times slower.
 */
export const SLOW_VITALS_BUDGET: Vitals = {
  // Measured 4.9 s on the slow phone and the 320 px screen (2026-12-12).
  lcpMs: 8000,
  // 0.14 on the sign-up page before the fonts stopped swapping in late (app/fonts.ts).
  cls: 0.1,
  // Measured 24 ms; the edge of Google's "needs improvement".
  inpMs: 500,
  transferBytes: 256 * KB,
};

export function vitalsBudgetFor(slow: boolean): Vitals {
  return slow ? SLOW_VITALS_BUDGET : VITALS_BUDGET;
}

/** Memory after many trips between the signed-in pages (see the spec). */
// Measured over 10 rounds of the template's three signed-in pages: the memory in use
// grew by 0.4 MB, listeners and page elements not at all.
export const MEMORY_BUDGET = {
  warmUpRounds: 3,
  rounds: 10,
  heapGrowthBytes: 2 * KB * KB,
  listenerGrowth: 20,
  nodeGrowth: 300,
} as const;
