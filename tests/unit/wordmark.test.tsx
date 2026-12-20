/**
 * The wordmark, the browser-tab picture and the one icon set (app-business-core issue
 * 1563). The generated files themselves are made and checked by the factory.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

import { brand, initials } from "@/lib/brand";
import { faviconUrl, initialOf, splitName } from "@/lib/brand-mark";
import { Wordmark } from "@/components/Wordmark";
import * as icons from "@/components/icons";

const ROOT = resolve(__dirname, "../..");
const svgOf = (url: string) => decodeURIComponent(url.replace("data:image/svg+xml,", ""));
// Every test starts from a plain mark of the name's first letter, whatever this app chose:
// with K9Coach's paw beside its name, three of these failed before anyone had worked on the
// app (20 Dec 2026). What an app did choose is checked by the factory (agents/brand.py).
const originalBrand = { ...brand };
const originalInitials = { ...initials };
beforeEach(() => {
  Object.assign(brand, { beside: false, icon: null });
  Object.assign(initials, { A: "M1 1", M: "M2 2" });
});
afterEach(() => {
  Object.assign(brand, originalBrand);
  for (const k of Object.keys(initials)) delete initials[k];
  Object.assign(initials, originalInitials);
});

// The factory draws the same names by the same rules; tests/contract/test_brand.py in
// app-business-core holds its copy to this same table.
const NAMES: [string, [string, string], string][] = [
  ["K9Coach", ["K9", "Coach"], "K"],
  ["Muddy Paws", ["Muddy", " Paws"], "M"],
  ["BrightDesk", ["Bright", "Desk"], "B"],
  ["Testament", ["", "Testament"], "T"],
  ["3 Peaks", ["3", " Peaks"], "3"],
  ["étoile", ["", "étoile"], "E"],
  ["日本", ["", "日本"], ""],
];

describe("the name", () => {
  it.each(NAMES)("%s splits into its two parts and gives its letter", (name, parts, letter) => {
    expect(splitName(name)).toEqual(parts);
    expect(splitName(name).join("")).toBe(name);
    expect(initialOf(name)).toBe(letter);
  });

  it("is real text, whole, in the heading font", () => {
    Object.assign(brand, { split: true, colours: ["text-foreground", "text-link"] });
    const html = renderToStaticMarkup(<Wordmark name="K9Coach" />);
    expect(html.replace(/<[^>]+>/g, "")).toBe("K9Coach");
    expect(html).toContain("font-display font-bold");
    expect(html).toContain('<span class="text-foreground">K9</span>Coach');
  });

  it("stands alone unless the app chose the mark beside it", () => {
    expect(renderToStaticMarkup(<Wordmark name="Acme" />)).not.toContain("<img");
    Object.assign(brand, { beside: true });
    expect(renderToStaticMarkup(<Wordmark name="Acme" />)).toContain('alt=""');
  });

  it("is on every page once, from the root layout", () => {
    const layout = readFileSync(resolve(ROOT, "app/layout.tsx"), "utf8");
    expect(layout.match(/<Wordmark /g)).toHaveLength(1);
    expect(layout).toContain("faviconUrl(appName)");
  });
});

describe("the browser-tab picture", () => {
  const parse = (url: string) => new DOMParser().parseFromString(svgOf(url), "image/svg+xml").documentElement;

  it("shows the name's first letter on the theme's own colour", () => {
    const svg = parse(faviconUrl("Muddy Paws"));
    expect(svg.querySelector("rect")?.getAttribute("fill")).toBe(brand.tile.colour);
    expect(svg.querySelectorAll("path")).toHaveLength(1);
    expect(faviconUrl("Muddy Paws")).not.toBe(faviconUrl("Acme"));
    expect(faviconUrl("Muddy Paws")).toBe(faviconUrl("mud"));
  });

  it("shows the icon the app chose, whatever the name", () => {
    Object.assign(brand, { icon: { d: "M1 1h2", box: 256, line: 0 } });
    const path = parse(faviconUrl("Acme")).querySelector("path");
    expect(path?.getAttribute("d")).toBe("M1 1h2");
    expect(path?.getAttribute("fill")).toBe(brand.tile.ink);
    Object.assign(brand, { icon: { d: "M1 1h2", box: 24, line: 2 } });
    expect(parse(faviconUrl("Acme")).querySelector("path")?.getAttribute("stroke-width")).toBe("2");
  });

  it("is a plain square for a name with no letter to draw, and never carries the name", () => {
    expect(parse(faviconUrl("日本")).querySelector("path")).toBeNull();
    expect(svgOf(faviconUrl('"><script>x</script>'))).not.toContain("script");
  });
});

describe("the icon set", () => {
  it("hides an icon from screen readers unless it is named", () => {
    const { SearchIcon } = icons;
    expect(renderToStaticMarkup(<SearchIcon />)).toContain('aria-hidden="true"');
    const named = renderToStaticMarkup(<SearchIcon aria-label="Search" />);
    expect(named).toContain('role="img"');
    expect(named).not.toContain("aria-hidden");
  });

  it("is the only one: no page or component brings in another", () => {
    const files = ["app", "components", "lib"].flatMap((dir) =>
      readdirSync(resolve(ROOT, dir), { recursive: true, encoding: "utf8" })
        .filter((f) => /\.tsx?$/.test(f))
        .map((f) => `${dir}/${f}`),
    );
    expect(files.length).toBeGreaterThan(100);
    const others = files.filter((f) =>
      /from\s+["'](?:lucide|@tabler|@heroicons|@phosphor|@fluentui|react-icons)/.test(
        readFileSync(resolve(ROOT, f), "utf8"),
      ),
    );
    expect(others).toEqual([]);
    const pkg = readFileSync(resolve(ROOT, "package.json"), "utf8");
    expect(pkg).not.toMatch(/lucide|tabler|heroicons|phosphor|fluentui|react-icons/);
  });
});

