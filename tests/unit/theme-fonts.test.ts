/**
 * Fonts are half of a theme (app-business-core card LNF.08, A2).
 *
 * A theme's two fonts reach the app through ONE generated file, app/fonts.ts,
 * written by the factory's design stage. It loads them with next/font/local
 * from the app's own app/fonts/ files and sets two variables on <html>; tailwind.config.ts reads
 * those through tokens, never through a hardcoded family name. These tests pin
 * each link of that chain, because a break anywhere in it fails silently: the
 * text simply renders in another font.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import type { Config } from "tailwindcss";
import config, { TYPOGRAPHY_TOKENS } from "../../tailwind.config";

const ROOT = resolve(__dirname, "../..");
const read = (p: string) => readFileSync(resolve(ROOT, p), "utf8");

/** Every .ts/.tsx file under `dir` — a plain walk, because a generated app or a
 *  clean export of the template has no git history to ask. */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(resolve(ROOT, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(path));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(relative(".", path));
  }
  return out;
}

async function build(markup: string, entry: string): Promise<string> {
  const result = await postcss([
    tailwindcss({ ...(config as Config), content: [{ raw: markup, extension: "html" }] }),
  ]).process(entry, { from: undefined });
  return result.css;
}

describe("app/fonts.ts — the theme's fonts", () => {
  const fonts = read("app/fonts.ts");

  it("loads fonts only through next/font/local, from the app's own app/fonts/ files (no outside request)", () => {
    const imports = [...fonts.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
    expect(imports).toEqual(["next/font/local"]);
    // Every file it names is in app/fonts/, so building the app downloads nothing
    // (app-business-core #1618: a build with no internet failed on next/font/google).
    const files = [...fonts.matchAll(/src: "\.\/fonts\/([a-z0-9-]+\.woff2)"/g)].map((m) => m[1]);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(existsSync(resolve(ROOT, "app/fonts", file)), file).toBe(true);
    expect(fonts).not.toMatch(/https?:\/\//);
    expect(fonts).not.toContain("@import");
  });

  it("sets the text font variable that tailwind.config.ts reads", () => {
    expect(fonts).toContain('variable: "--font-theme-sans"');
  });

  it("exports the class name the layout puts on <html>", () => {
    expect(fonts).toMatch(/export const themeFontClassName = \[/);
  });

  it("only ever sets the two theme variables", () => {
    const vars = [...fonts.matchAll(/variable: "([^"]+)"/g)].map((m) => m[1]);
    for (const v of vars) expect(["--font-theme-sans", "--font-theme-display"]).toContain(v);
  });
});

describe("app/layout.tsx applies the theme's fonts", () => {
  it("puts themeFontClassName on <html>", () => {
    const layout = read("app/layout.tsx");
    expect(layout).toContain('import { themeFontClassName } from "./fonts";');
    expect(layout).toMatch(/<html lang="en" className=\{themeFontClassName\}>/);
  });

  it("no other file loads a font", () => {
    // One place decides the fonts; a component importing its own would quietly
    // override the theme on that screen.
    const offenders: string[] = [];
    const files = ["app", "components", "lib"].flatMap(sources);
    expect(files).toContain("app/layout.tsx");
    for (const file of files) {
      if (file === "app/fonts.ts") continue;
      if (/from "next\/font\//.test(read(file))) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});

describe("tailwind.config.ts — font families are tokens", () => {
  const families = (config.theme?.extend?.fontFamily ?? {}) as Record<string, string>;

  it("sans, display and mono read their tokens, never a family name", () => {
    expect(families).toEqual({
      sans: "var(--font-sans)",
      display: "var(--font-display)",
      mono: "var(--font-mono)",
    });
  });

  it("every theme variable is read with a fallback, so a missing font is not a serif page", () => {
    // var(--undefined) in font-family drops the whole declaration and the text
    // inherits the browser's initial font (a serif). The fallback inside var()
    // is what turns a missing font file into the system stack instead.
    for (const [name, value] of Object.entries(TYPOGRAPHY_TOKENS)) {
      for (const m of value.matchAll(/var\((--font-theme-[a-z]+)([^)]*)\)/g)) {
        expect(m[2], `${name}: var(${m[1]}) has no fallback`).toMatch(/^,\s*\S/);
      }
    }
    expect(TYPOGRAPHY_TOKENS["--font-sans"]).toContain("var(--font-theme-sans,");
    expect(TYPOGRAPHY_TOKENS["--font-display"]).toContain("var(--font-theme-display,");
  });

  it("the page default (preflight) and headings use the tokens", async () => {
    const css = await build("<h1></h1>", "@tailwind base;");
    expect(css).toMatch(/html,\s*:host\s*\{[^}]*font-family:\s*var\(--font-sans\)/);
    expect(css).toMatch(/h1,\s*h2,\s*h3,\s*h4,\s*h5,\s*h6\s*\{\s*font-family:\s*var\(--font-display\)/);
    expect(css).toMatch(/--font-sans:\s*var\(--font-theme-sans, ui-sans-serif\)/);
  });

  it("font-display and font-mono utilities resolve to their tokens", async () => {
    const css = await build('<p class="font-display font-mono font-sans"></p>', "@tailwind utilities;");
    expect(css).toMatch(/\.font-display\s*\{\s*font-family:\s*var\(--font-display\)/);
    expect(css).toMatch(/\.font-mono\s*\{\s*font-family:\s*var\(--font-mono\)/);
  });
});
