/**
 * The design standard (app-business-core #1299), the template's own half.
 *
 * CEO, 7 Dec 2026: version 0 must look best in class and must not look as
 * though AI made it. The full standard and its end-of-build check live in the
 * factory (design-library/design-standard.json, agents/build/design_check.py);
 * these assertions hold the parts that are built into the template itself, so
 * every app starts inside the standard:
 *
 *  - DS-MOTION: the stylesheet switches motion off for people who ask their
 *    device for reduced motion (the factory's design stage writes the same
 *    block into every app's globals.css).
 *  - DS-CORNERS: the shared card takes the theme's radius (rounded-lg reads
 *    --radius); it was rounded-xl, a fixed 0.75rem that ignored every theme.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "../..");
const read = (p: string) => readFileSync(resolve(ROOT, p), "utf8");

describe("design standard — built into the template", () => {
  it("globals.css turns motion off under prefers-reduced-motion", () => {
    const css = read("app/globals.css");
    const block = css.match(/@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{([\s\S]*?)\n\}/);
    expect(block, "app/globals.css has no prefers-reduced-motion block").not.toBeNull();
    expect(block![1]).toMatch(/animation-duration:\s*0\.01ms\s*!important/);
    expect(block![1]).toMatch(/transition-duration:\s*0\.01ms\s*!important/);
  });

  it("the shared card takes the theme's corner radius", () => {
    const card = read("components/ui/card.tsx");
    expect(card).toContain('"part-card rounded-lg border bg-card text-card-foreground shadow-sm"');
    expect(card).not.toMatch(/rounded-(xl|2xl|3xl)/);
  });
});
