// app-business-core #1459: every CI job that runs `next build` keeps Next.js's build
// cache (.next/cache) between runs, keyed on the job, the lock file and the source, so
// a rebuild reuses what has not changed. Speed only: the step restores and saves a
// folder, and no check is skipped.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ci = readFileSync(".github/workflows/ci.yml", "utf8");

// Each top-level job's text, by name.
function jobs(text: string): Record<string, string> {
  const body = text.slice(text.indexOf("\njobs:\n"));
  const out: Record<string, string> = {};
  const heads = [...body.matchAll(/^ {2}([a-z0-9-]+):$/gm)];
  heads.forEach((m, i) => {
    out[m[1]] = body.slice(m.index, heads[i + 1]?.index ?? body.length);
  });
  return out;
}

// A job builds when it runs `npm run build` itself, or an e2e suite whose Playwright
// web server runs `npm run build && npm run start` (playwright.config.ts).
const BUILDS = /npm run build|npm run test:(e2e|layout|isolation)/;

describe("the Next.js build cache in CI (#1459)", () => {
  const all = jobs(ci);
  const building = Object.entries(all).filter(([, t]) => BUILDS.test(t));

  it("finds the jobs that build", () => {
    expect(building.map(([n]) => n).sort()).toEqual([
      "active-scan",
      "ci",
      "correctness-gate",
      "load-test",
    ]);
  });

  it.each(building.map(([n]) => n))(
    "%s keeps .next/cache, after install and before the build",
    (name) => {
      const job = all[name];
      const step = job.indexOf("name: Keep the Next.js build cache");
      expect(step).toBeGreaterThan(job.indexOf("run: npm ci"));
      expect(step).toBeLessThan(job.search(BUILDS));
      const block = job.slice(step, job.indexOf("\n\n", step));
      expect(block).toMatch(/uses: actions\/cache@[0-9a-f]{40} # v6/);
      expect(block).toContain("path: ${{ github.workspace }}/.next/cache");
      expect(block).toContain(
        "key: nextjs-${{ runner.os }}-${{ github.job }}-${{ hashFiles('package-lock.json') }}-${{ hashFiles(",
      );
      expect(block).toContain("'!node_modules/**'");
      expect(block).toContain(
        "restore-keys: |\n            nextjs-${{ runner.os }}-${{ github.job }}-${{ hashFiles('package-lock.json') }}-",
      );
    },
  );

  it("only speeds the build: never skips a step on a cache hit", () => {
    expect(ci).not.toMatch(/cache-hit/);
  });
});
