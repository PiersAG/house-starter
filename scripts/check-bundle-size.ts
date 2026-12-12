// What each page makes a browser download before it can run (app-business-core issue
// 765; Matt Murphy #297: "performance optimization for slow connections", "bundle size
// optimization"). Reads the built app's manifests and, for every page, adds up the
// compressed size of the scripts and style sheets its first load needs: the shared
// start-up scripts, every layout on the page's path and the page itself. Fails when any
// page, or the part shared by every page, is over its budget in
// config/performance-budgets.ts. Run by the correctness gate after `npm run build`:
//
//   npx tsx scripts/check-bundle-size.ts            # .next
//   npx tsx scripts/check-bundle-size.ts <dir>
//
// Next.js's own "First Load JS" column leaves out the layouts (the template's dashboard
// layout alone adds two chunks), so this counts them itself rather than trusting it.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { BUNDLE_BUDGETS } from "../config/performance-budgets";

export type PageLoad = { page: string; jsBytes: number; cssBytes: number; ownJsBytes: number };
export type BundleProblem = { page: string; what: string; bytes: number; budget: number };
export type BundleReport = { shared: { jsBytes: number }; pages: PageLoad[]; problems: BundleProblem[] };

type Budgets = {
  sharedJsBytes: number;
  pageJsBytes: number;
  pageOwnJsBytes: number;
  pageCssBytes: number;
};

const sizes = new Map<string, number>();
function gzipped(buildDir: string, file: string): number {
  const full = join(buildDir, file);
  const known = sizes.get(full);
  if (known !== undefined) return known;
  if (!existsSync(full)) throw new Error(`the build manifest names ${file}, which is not in ${buildDir}`);
  const n = gzipSync(readFileSync(full), { level: 9 }).length;
  sizes.set(full, n);
  return n;
}

/** The app-router entries a page's first load needs: every layout on its path, then the page. */
export function entriesFor(page: string, entries: Set<string>): string[] {
  const route = page.replace(/\/page$/, "");
  const parts = route.split("/").filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i <= parts.length; i++) {
    const layout = `/${parts.slice(0, i).join("/")}${i === 0 ? "" : "/"}layout`;
    if (entries.has(layout)) out.push(layout);
  }
  out.push(page);
  return out;
}

const sum = (buildDir: string, files: Iterable<string>) =>
  [...files].reduce((n, f) => n + gzipped(buildDir, f), 0);

/** Every page's first-load size and every budget it breaks. */
export function checkBundleSize(buildDir: string, budgets: Budgets = BUNDLE_BUDGETS): BundleReport {
  const appManifest = join(buildDir, "app-build-manifest.json");
  const buildManifest = join(buildDir, "build-manifest.json");
  if (!existsSync(appManifest) || !existsSync(buildManifest)) {
    throw new Error(`No build manifests under ${buildDir}: build the app first (npm run build).`);
  }
  const app = JSON.parse(readFileSync(appManifest, "utf8")) as { pages: Record<string, string[]> };
  const root = JSON.parse(readFileSync(buildManifest, "utf8")) as { rootMainFiles: string[] };
  const shared = new Set(root.rootMainFiles.filter((f) => f.endsWith(".js")));
  const entries = new Set(Object.keys(app.pages));
  const pages: PageLoad[] = [];
  const problems: BundleProblem[] = [];
  const sharedJs = sum(buildDir, shared);
  if (sharedJs > budgets.sharedJsBytes) {
    problems.push({ page: "(every page)", what: "shared scripts", bytes: sharedJs, budget: budgets.sharedJsBytes });
  }
  for (const page of [...entries].filter((e) => e.endsWith("/page")).sort()) {
    const files = new Set<string>(shared);
    for (const entry of entriesFor(page, entries)) for (const f of app.pages[entry] ?? []) files.add(f);
    const js = [...files].filter((f) => f.endsWith(".js"));
    const css = [...files].filter((f) => f.endsWith(".css"));
    const load: PageLoad = {
      page: page.replace(/\/page$/, "") || "/",
      jsBytes: sum(buildDir, js),
      cssBytes: sum(buildDir, css),
      ownJsBytes: sum(buildDir, js.filter((f) => !shared.has(f))),
    };
    pages.push(load);
    const over = (what: string, bytes: number, budget: number) => {
      if (bytes > budget) problems.push({ page: load.page, what, bytes, budget });
    };
    over("first-load scripts", load.jsBytes, budgets.pageJsBytes);
    over("its own scripts (beyond the shared ones)", load.ownJsBytes, budgets.pageOwnJsBytes);
    over("style sheets", load.cssBytes, budgets.pageCssBytes);
  }
  if (pages.length === 0) throw new Error(`The build under ${buildDir} lists no pages.`);
  return { shared: { jsBytes: sharedJs }, pages, problems };
}

const kb = (n: number) => `${(n / 1024).toFixed(1)} kB`;

function main(): void {
  const dir = process.argv[2] ?? join(process.cwd(), ".next");
  let report: BundleReport;
  try {
    report = checkBundleSize(dir);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  const largest = [...report.pages].sort((a, b) => b.jsBytes - a.jsBytes).slice(0, 5);
  console.log(`Shared scripts: ${kb(report.shared.jsBytes)} compressed (budget ${kb(BUNDLE_BUDGETS.sharedJsBytes)}).`);
  console.log(`Largest first loads (budget ${kb(BUNDLE_BUDGETS.pageJsBytes)} of scripts a page):`);
  for (const p of largest) console.log(`  ${p.page}: ${kb(p.jsBytes)} scripts, ${kb(p.cssBytes)} styles`);
  if (report.problems.length > 0) {
    console.error(`${report.problems.length} page budget(s) broken (config/performance-budgets.ts):`);
    for (const p of report.problems) console.error(`  ${p.page}: ${p.what} ${kb(p.bytes)}, over the ${kb(p.budget)} budget`);
    process.exit(1);
  }
  console.log(`All ${report.pages.length} pages are within their download budgets.`);
}

if (process.argv[1]?.endsWith("check-bundle-size.ts")) main();
