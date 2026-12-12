// @vitest-environment node
// Front-end performance (app-business-core issue 765; Matt Murphy #297). Requirements
// met here, word for word:
//
//   R1279 "state management that doesn't leak memory" → `every effect that starts
//         something stops it`: the whole app is read, and a leaking effect fails CI.
//         The running app's memory is measured by tests/awkward/performance.spec.ts.
//   R1283 "animation performance" → `the app animates only what the graphics processor
//         can move`: no `transition-all`, no transition or keyframes of a layout
//         property, anywhere in the app.
//   R1283 "bundle size optimization" → `the download budget`: scripts/check-bundle-size.ts
//         counts every page's first load, layouts included, and fails over budget; it
//         runs on the real build in the correctness gate. The "More" menu's library
//         loads only when there is a "More" menu (components/AppNav.tsx).
//   R1279 "performance optimization for slow connections" → the budgets themselves and
//         the font rule below; measured on the slow connection by the browser test.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkBundleSize, entriesFor } from "../../scripts/check-bundle-size";
import { checkAnimations, checkClasses, checkCss, checkTailwindKeyframes } from "../../scripts/check-animations";
import { checkEffectCleanup, checkEffectSource } from "../../scripts/check-effect-cleanup";
import {
  BUNDLE_BUDGETS,
  MEMORY_BUDGET,
  SLOW_VITALS_BUDGET,
  VITALS_BUDGET,
  vitalsBudgetFor,
} from "../../config/performance-budgets";

const ROOT = resolve(__dirname, "../..");
const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fake `.next` folder: manifests plus files of random bytes, which gzip cannot shrink. */
function build(pages: Record<string, string[]>, rootMain: string[], files: Record<string, number>): string {
  const dir = mkdtempSync(join(tmpdir(), "bundle-size-"));
  made.push(dir);
  writeFileSync(join(dir, "app-build-manifest.json"), JSON.stringify({ pages }));
  writeFileSync(join(dir, "build-manifest.json"), JSON.stringify({ rootMainFiles: rootMain }));
  for (const [name, size] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), randomBytes(size));
  }
  return dir;
}

describe("the download budget (bundle size)", () => {
  const budgets = { sharedJsBytes: 3000, pageJsBytes: 6000, pageOwnJsBytes: 3500, pageCssBytes: 1000 };

  it("counts every layout on a page's path, which Next.js's own column leaves out", () => {
    const entries = new Set(["/layout", "/dashboard/layout", "/dashboard/settings/page", "/login/page"]);
    expect(entriesFor("/dashboard/settings/page", entries)).toEqual(["/layout", "/dashboard/layout", "/dashboard/settings/page"]);
    expect(entriesFor("/login/page", entries)).toEqual(["/layout", "/login/page"]);
  });

  it("passes pages within budget and adds the shared, layout and page scripts", () => {
    const dir = build(
      {
        "/layout": ["static/main.js", "static/layout.js", "static/a.css"],
        "/dashboard/layout": ["static/main.js", "static/dash.js"],
        "/dashboard/page": ["static/main.js", "static/page.js"],
      },
      ["static/main.js"],
      { "static/main.js": 2000, "static/layout.js": 500, "static/dash.js": 1000, "static/page.js": 500, "static/a.css": 300 },
    );
    const report = checkBundleSize(dir, budgets);
    expect(report.problems).toEqual([]);
    const page = report.pages.find((p) => p.page === "/dashboard")!;
    expect(page.jsBytes).toBeGreaterThan(page.ownJsBytes);
    expect(page.ownJsBytes).toBeGreaterThan(1900); // layout + dashboard layout + page, compressed
    expect(page.cssBytes).toBeGreaterThan(200);
  });

  it("fails a page over its budget, naming the page", () => {
    const dir = build(
      { "/layout": ["static/main.js"], "/heavy/page": ["static/main.js", "static/chart-library.js"] },
      ["static/main.js"],
      { "static/main.js": 2000, "static/chart-library.js": 5000 },
    );
    const { problems } = checkBundleSize(dir, budgets);
    expect(problems.map((p) => `${p.page}: ${p.what}`)).toEqual([
      "/heavy: first-load scripts",
      "/heavy: its own scripts (beyond the shared ones)",
    ]);
  });

  it("fails loudly with no build, or a manifest naming a missing file", () => {
    const empty = mkdtempSync(join(tmpdir(), "bundle-size-"));
    made.push(empty);
    expect(() => checkBundleSize(empty, budgets)).toThrow(/build the app first/);
    const dir = build({ "/x/page": ["static/gone.js"] }, [], {});
    expect(() => checkBundleSize(dir, budgets)).toThrow(/static\/gone\.js/);
  });

  it("the budgets are the measured template plus room, not more", () => {
    expect(BUNDLE_BUDGETS.sharedJsBytes).toBe(120 * 1024);
    expect(BUNDLE_BUDGETS.pageJsBytes).toBe(160 * 1024);
    expect(BUNDLE_BUDGETS.pageOwnJsBytes).toBe(64 * 1024);
    expect(BUNDLE_BUDGETS.pageCssBytes).toBe(32 * 1024);
  });

  it("the correctness gate runs the check on the real build", () => {
    const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["check:bundle-size"]).toBe("tsx scripts/check-bundle-size.ts");
    const gate = ci.slice(ci.indexOf("correctness-gate:"));
    expect(gate.indexOf("run: npm run check:bundle-size")).toBeGreaterThan(gate.indexOf("run: npm run build"));
  });

  it("the More menu's library is loaded on demand, not on every signed-in page", () => {
    const nav = readFileSync(join(ROOT, "components/AppNav.tsx"), "utf8");
    expect(nav).toMatch(/dynamic\(\(\) => import\("@\/components\/AppNavMore"\)\)/);
    expect(nav).not.toMatch(/from "@\/components\/ui\/dropdown-menu"/);
  });
});

describe("the app animates only what the graphics processor can move", () => {
  it("the whole app passes", () => {
    const { checked, problems } = checkAnimations(ROOT);
    expect(checked).toBeGreaterThan(50);
    expect(problems).toEqual([]);
  });

  it("refuses transition-all and transitions of layout properties in classes", () => {
    expect(checkClasses("a.tsx", '<div className="p-2 transition-all" />')).toHaveLength(1);
    expect(checkClasses("a.tsx", '<div className="transition-[width,opacity]" />').map((p) => p.why)).toEqual([
      "transitions width, a layout property",
    ]);
    expect(checkClasses("a.tsx", '<div className="[transition:height_200ms]" />')).toHaveLength(1);
    expect(checkClasses("a.tsx", '<div className="transition-[color,background-color,box-shadow] transition-opacity transition-transform animate-spin" />')).toEqual([]);
  });

  it("refuses transition: all, layout transitions and layout keyframes in stylesheets", () => {
    expect(checkCss("a.css", ".x { transition: all 200ms ease; }")).toHaveLength(1);
    expect(checkCss("a.css", ".x { transition: opacity 1s, margin-left 1s; }").map((p) => p.why)).toEqual([
      "transitions margin-left, a layout property",
    ]);
    expect(checkCss("a.css", "@keyframes grow { from { height: 0 } to { height: 10px } }").length).toBeGreaterThan(0);
    expect(checkCss("a.css", "@keyframes fade { from { opacity: 0; transform: scale(.95) } to { opacity: 1 } }")).toEqual([]);
    // The reduced-motion block sets durations, which is not a transition of anything.
    expect(checkCss("a.css", "* { transition-duration: 0.01ms !important; animation-duration: 0.01ms; }")).toEqual([]);
  });

  it("refuses Tailwind keyframes that change a layout property", () => {
    const cfg = "theme: { extend: { keyframes: { open: { from: { maxHeight: '0' }, to: { opacity: '1' } } } } }";
    expect(checkTailwindKeyframes("tailwind.config.ts", cfg).map((p) => p.why)).toEqual(["animates maxHeight, a layout property"]);
  });
});

describe("every effect that starts something stops it", () => {
  it("the whole app passes", () => {
    const { checked, problems } = checkEffectCleanup(ROOT);
    expect(checked).toBeGreaterThan(100);
    expect(problems).toEqual([]);
  });

  it("finds the app's real listeners: the offline notice would fail without its clean-up", () => {
    const src = readFileSync(join(ROOT, "components/OfflineNotice.tsx"), "utf8");
    expect(checkEffectSource("OfflineNotice.tsx", src)).toEqual([]);
    const leaking = src.replace(/return \(\) => \{[\s\S]*?\};\n/, "");
    expect(leaking).not.toEqual(src);
    expect(checkEffectSource("OfflineNotice.tsx", leaking).map((p) => p.starts)).toEqual(["addEventListener"]);
  });

  it("refuses timers, observers and connections with no clean-up", () => {
    const cases: Array<[string, string]> = [
      ["setInterval", "useEffect(() => { setInterval(tick, 1000); }, []);"],
      ["setTimeout", "useEffect(() => { const t = setTimeout(go, 10); }, []);"],
      ["new ResizeObserver", "useLayoutEffect(() => { new ResizeObserver(cb).observe(el); }, []);"],
      ["new WebSocket", "React.useEffect(() => { const ws = new WebSocket(url); }, [url]);"],
      ["subscribe", "useEffect(() => { store.subscribe(render); }, []);"],
    ];
    for (const [starts, code] of cases) {
      expect(checkEffectSource("a.tsx", code).map((p) => p.starts), code).toEqual([starts]);
    }
  });

  it("accepts an effect that returns its clean-up, or starts nothing", () => {
    for (const code of [
      "useEffect(() => { const t = setInterval(tick, 1000); return () => clearInterval(t); }, []);",
      "useEffect(() => store.subscribe(render), []);",
      "useEffect(() => { if (!on) return; const o = new IntersectionObserver(cb); o.observe(el); return () => o.disconnect(); }, [on]);",
      "useEffect(() => { document.title = title; }, [title]);",
    ]) {
      expect(checkEffectSource("a.tsx", code), code).toEqual([]);
    }
  });

  it("a return inside a nested function is not the effect's clean-up", () => {
    const code = "useEffect(() => { const f = () => { return 1; }; window.addEventListener('x', f); }, []);";
    expect(checkEffectSource("a.tsx", code)).toHaveLength(1);
  });
});

describe("the page-speed and memory budgets", () => {
  it("on an ordinary connection: Google's good thresholds", () => {
    expect(VITALS_BUDGET).toMatchObject({ lcpMs: 2500, cls: 0.1, inpMs: 200 });
    expect(vitalsBudgetFor(false)).toBe(VITALS_BUDGET);
  });

  it("on the slow connection: no more jumping, typing within 500 ms on a slow processor", () => {
    expect(SLOW_VITALS_BUDGET).toMatchObject({ cls: 0.1, inpMs: 500 });
    expect(SLOW_VITALS_BUDGET.lcpMs).toBeLessThanOrEqual(10_000);
    expect(vitalsBudgetFor(true)).toBe(SLOW_VITALS_BUDGET);
  });

  it("memory is measured over enough trips to show a leak", () => {
    expect(MEMORY_BUDGET.rounds).toBeGreaterThanOrEqual(10);
    expect(MEMORY_BUDGET.heapGrowthBytes).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it("every font is loaded so a slow connection never redraws the page", () => {
    const fonts = readFileSync(join(ROOT, "app/fonts.ts"), "utf8");
    expect(fonts).toContain('display: "optional"');
    expect(fonts).not.toContain('display: "swap"');
  });
});
