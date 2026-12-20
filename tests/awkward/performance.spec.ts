/**
 * Speed on a slow connection, smooth interaction and no memory leaks, measured in a
 * real browser (app-business-core issue 765). Runs in the Chromium-based awkward
 * projects (playwright.config.ts): a desktop Chromium, a 2019 Android phone on the slow
 * connection with a processor slowed four times, and a 320 px screen on the same
 * connection. Chromium is the browser that reports these measurements; the other
 * browsers run the first-visit journeys (journeys.spec.ts).
 *
 * Requirements met here, word for word (Matt Murphy #297):
 *
 *   R1279 "performance optimization for slow connections" → `a first visit … stays
 *         within the page-speed budgets`, on the slow connection: when the main content
 *         appears (Largest Contentful Paint), how much the page jumps while loading
 *         (Cumulative Layout Shift) and how much it downloads; and the download budget
 *         every page is held to on the built app (scripts/check-bundle-size.ts).
 *   R1279 "state management that doesn't leak memory" → `moving between pages many
 *         times does not leak memory`: memory, listeners and elements after many trips
 *         between the signed-in pages stay within the budget; every effect that starts
 *         something stops it (tests/unit/front-end-performance.test.ts).
 *   R1283 "animation performance" → `typing answers quickly` (no interaction slower
 *         than the Interaction to Next Paint budget) and the animation rule
 *         (scripts/check-animations.ts, tests/unit/front-end-performance.test.ts).
 *   R1283 "bundle size optimization" → the bundle budget on the built app (CI step
 *         "Every page within its download budget") and the transfer budget below.
 *
 * Budgets: config/performance-budgets.ts.
 */

import { existsSync } from "node:fs";
import type { CDPSession, Page } from "@playwright/test";
import { test, expect } from "./fixture";
import { isSlowProject } from "../support/slow-device";
import { expectNoCrashScreen, signUp, uniqueEmail, watchForFailures } from "../support/browser";
import { MEMORY_BUDGET, vitalsBudgetFor, type Vitals } from "../../config/performance-budgets";

// Pages a first-time visitor reaches before signing in: each is measured on a fresh
// browser with nothing cached, which is what a first visit on a slow phone is.
const FIRST_VISIT_PAGES = ["/", "/login", "/signup"] as const;
// Pages with a field to type into, for the interaction measurement.
const TYPING_PAGES = new Set<string>(["/login", "/signup"]);

/** Collect the page-speed measurements from the first byte of every page. */
async function observeVitals(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __vitals: { lcp: number; cls: number; inp: number } };
    w.__vitals = { lcp: 0, cls: 0, inp: 0 };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__vitals.lcp = Math.max(w.__vitals.lcp, e.startTime);
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as Array<{ value: number; hadRecentInput: boolean }>) {
        if (!e.hadRecentInput) w.__vitals.cls += e.value;
      }
    }).observe({ type: "layout-shift", buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as Array<{ duration: number; interactionId?: number }>) {
        if (e.interactionId) w.__vitals.inp = Math.max(w.__vitals.inp, e.duration);
      }
    }).observe({ type: "event", buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
  });
}

async function readVitals(page: Page): Promise<Vitals> {
  const v = await page.evaluate(() => (window as unknown as { __vitals: { lcp: number; cls: number; inp: number } }).__vitals);
  const transferBytes = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation") as PerformanceResourceTiming[];
    const res = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    return [...nav, ...res].reduce((n, e) => n + (e.transferSize || 0), 0);
  });
  return { lcpMs: Math.round(v.lcp), cls: Number(v.cls.toFixed(4)), inpMs: Math.round(v.inp), transferBytes };
}

for (const path of FIRST_VISIT_PAGES) {
  test(`a first visit to ${path} stays within the page-speed budgets`, async ({ page }, testInfo) => {
    const slow = isSlowProject(testInfo);
    const budget = vitalsBudgetFor(slow);
    const watch = watchForFailures(page);
    await observeVitals(page);
    const res = await page.goto(path, { waitUntil: "load" });
    expect(res?.status() ?? 0, `${path} answered`).toBeLessThan(400);
    await expectNoCrashScreen(page, path);
    // Let the page settle: a shift or a larger paint shortly after load still counts.
    await page.waitForLoadState("networkidle");
    if (TYPING_PAGES.has(path)) {
      const field = page.locator("input[type=email]").first();
      await field.click();
      await field.pressSequentially(uniqueEmail(testInfo, "typing"), { delay: 30 });
      // Wait for the browser to report the key presses, not for a fixed time.
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { __vitals: { inp: number } }).__vitals.inp))
        .toBeGreaterThan(0);
    }
    const v = await readVitals(page);
    testInfo.annotations.push({ type: "vitals", description: `${path}: ${JSON.stringify(v)}` });
    console.log(`[vitals] ${testInfo.project.name} ${path} ${JSON.stringify(v)}`);
    expect(v.lcpMs, `${path}: the main content appeared (LCP) within ${budget.lcpMs} ms`).toBeGreaterThan(0);
    expect(v.lcpMs, `${path}: the main content appeared (LCP) within ${budget.lcpMs} ms`).toBeLessThanOrEqual(budget.lcpMs);
    expect(v.cls, `${path}: the page jumped while loading (CLS) by no more than ${budget.cls}`).toBeLessThanOrEqual(budget.cls);
    expect(v.transferBytes, `${path}: downloaded no more than ${budget.transferBytes} bytes`).toBeLessThanOrEqual(budget.transferBytes);
    if (TYPING_PAGES.has(path)) {
      expect(v.inpMs, `${path}: typing answered (INP) within ${budget.inpMs} ms`).toBeGreaterThan(0);
      expect(v.inpMs, `${path}: typing answered (INP) within ${budget.inpMs} ms`).toBeLessThanOrEqual(budget.inpMs);
    }
    watch.check(`first visit to ${path}`);
  });
}

type Weight = { heapBytes: number; listeners: number; nodes: number };

async function weigh(cdp: CDPSession): Promise<Weight> {
  // Twice: one collection can leave objects that only the next one frees.
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  const { metrics } = await cdp.send("Performance.getMetrics");
  const m = (name: string) => metrics.find((x) => x.name === name)?.value ?? Number.NaN;
  return { heapBytes: m("JSHeapUsedSize"), listeners: m("JSEventListeners"), nodes: m("Nodes") };
}

test("moving between pages many times does not leak memory", async ({ page }, testInfo) => {
  test.skip(isSlowProject(testInfo), "memory is measured once, on the desktop Chromium project");
  testInfo.setTimeout(testInfo.timeout * 4);
  const watch = watchForFailures(page);
  await signUp(page, { email: uniqueEmail(testInfo, "memory"), name: "Memory Check" });
  await page.goto("/dashboard");
  const nav = page.getByRole("navigation", { name: "Primary" });
  // A newly made phone-first app has one main area in its bar, and the rest behind More.
  test.skip(
    existsSync("BUILD-BRIEF.md") && (await nav.locator("a[href^='/']").count()) < 2,
    "nothing is built in this app yet: there is one page to visit, so nothing to move between",
  );
  const hrefs = await nav.locator("a[href^='/']").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
  expect(hrefs.length, "the primary nav has pages to move between").toBeGreaterThanOrEqual(2);

  // One round: every page of the primary nav, by clicking its link, as a person does
  // (the app moves between pages without reloading, so anything left behind stays).
  const round = async () => {
    for (const href of hrefs) {
      await nav.locator(`a[href='${href}']`).first().click();
      await page.waitForURL((u) => u.pathname === href);
      await expect(page.locator("h1").first()).toBeVisible();
    }
  };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  // Warm up first: the first trips fill the app's own page cache, which is bounded.
  for (let i = 0; i < MEMORY_BUDGET.warmUpRounds; i++) await round();
  const before = await weigh(cdp);
  for (let i = 0; i < MEMORY_BUDGET.rounds; i++) await round();
  const after = await weigh(cdp);
  const grew = {
    heapBytes: after.heapBytes - before.heapBytes,
    listeners: after.listeners - before.listeners,
    nodes: after.nodes - before.nodes,
  };
  console.log(`[memory] ${hrefs.length} pages x ${MEMORY_BUDGET.rounds} rounds: before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
  expect(Number.isFinite(before.heapBytes) && before.heapBytes > 0, "the browser reported its memory").toBe(true);
  expect(grew.heapBytes, `memory grew by ${grew.heapBytes} bytes over ${MEMORY_BUDGET.rounds} rounds`).toBeLessThanOrEqual(MEMORY_BUDGET.heapGrowthBytes);
  expect(grew.listeners, `event listeners grew by ${grew.listeners}`).toBeLessThanOrEqual(MEMORY_BUDGET.listenerGrowth);
  expect(grew.nodes, `page elements grew by ${grew.nodes}`).toBeLessThanOrEqual(MEMORY_BUDGET.nodeGrowth);
  watch.check("memory rounds");
});
