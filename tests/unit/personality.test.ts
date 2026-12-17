/**
 * Personality settings (app-business-core issue 1562): the normal classes read the
 * app's tokens, an app that chose nothing looks exactly as before, and the parts and
 * the page marker the settings reach are really there.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import type { Config } from "tailwindcss";
import { renderToStaticMarkup } from "react-dom/server";
import defaults from "tailwindcss/defaultTheme";
import { vi } from "vitest";

import config from "../../tailwind.config";
import { routeOf } from "@/lib/look-page";

const ROOT = resolve(__dirname, "../..");
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");
const globals = read("app/globals.css");

async function css(classes: string): Promise<string> {
  const out = await postcss([
    tailwindcss({
      ...(config as Config),
      content: [{ raw: `<i class="${classes}">`, extension: "html" }],
    }),
  ]).process("@tailwind utilities;", { from: undefined });
  return out.css;
}

/** Each token's usual value, put in place of the var() that reads it. */
const atDefault = (value: string) =>
  value
    .replace(/calc\((.+) \* var\(--(?:density|type-scale|motion), 1\)\)/, "$1")
    .replace(/^min\((.+), 300ms\)$/, "$1")
    .replace(/^var\(--shadow-[a-z]+, (.+)\)$/, "$1");

describe("the normal classes follow the app's settings", () => {
  it.each([
    ["p-4", "padding", "var(--density, 1)"],
    ["gap-2", "gap", "var(--density, 1)"],
    ["mt-6", "margin-top", "var(--density, 1)"],
    ["text-2xl", "font-size", "var(--type-scale, 1)"],
    ["text-fluid-3xl", "font-size", "var(--type-scale, 1)"],
    ["transition-colors", "transition-duration", "var(--motion, 1)"],
    ["shadow-md", "--tw-shadow", "var(--shadow-md,"],
    ["animate-pulse", "animation", "var(--motion, 1)"],
  ])("%s reads its token", async (name, property, token) => {
    const out = await css(name);
    const line = out
      .split("\n")
      .find((l) => l.trim().startsWith(`${property}:`));
    expect(line, out).toContain(token);
  });

  it("a negative margin still mirrors the padding it undoes", async () => {
    expect(await css("-mx-4")).toContain(
      "margin-left: calc(calc(1rem * var(--density, 1)) * -1)",
    );
  });

  it("leaves heights, reading sizes and the loading spinner alone", async () => {
    const out = await css(
      "h-11 min-h-11 text-base text-sm text-fluid-base animate-spin w-4",
    );
    expect(out).not.toMatch(/--density|--type-scale|--motion/);
  });
});

describe("an app that chose nothing looks exactly as before", () => {
  it.each([
    ["shadow-sm", "sm"],
    ["shadow", "DEFAULT"],
    ["shadow-md", "md"],
    ["shadow-lg", "lg"],
  ])("%s is Tailwind's own shadow", (_name, key) => {
    const ours = (config.theme!.extend!.boxShadow as Record<string, string>)[
      key
    ];
    expect(atDefault(ours)).toBe(
      (defaults.boxShadow as Record<string, string>)[key],
    );
  });

  it("heading sizes and line heights are Tailwind's own", () => {
    const sizes = config.theme!.extend!.fontSize as Record<
      string,
      [string, { lineHeight: string }]
    >;
    for (const step of [
      "lg",
      "xl",
      "2xl",
      "3xl",
      "4xl",
      "5xl",
      "6xl",
      "7xl",
      "8xl",
      "9xl",
    ]) {
      const [size, { lineHeight }] = sizes[step];
      expect([atDefault(size), { lineHeight: atDefault(lineHeight) }]).toEqual(
        (defaults.fontSize as unknown as Record<string, unknown>)[step],
      );
    }
  });

  it("transition lengths are Tailwind's own, and none can pass 300ms", () => {
    const ours = config.theme!.extend!.transitionDuration as Record<
      string,
      string
    >;
    for (const [step, value] of Object.entries(ours)) {
      expect(atDefault(value)).toBe(
        (defaults.transitionDuration as Record<string, string>)[step],
      );
      expect(value).toMatch(/^min\(.+, 300ms\)$/);
    }
  });

  it("every spacing step keeps its size", () => {
    const spacing = { "0": "0px", px: "1px", "4": "1rem" };
    const padding = config.theme!.extend!.padding as (
      a: object,
    ) => Record<string, string>;
    const ours = padding({ theme: () => spacing });
    expect(
      Object.fromEntries(
        Object.entries(ours).map(([k, v]) => [k, atDefault(v)]),
      ),
    ).toEqual(spacing);
  });
});

describe("the block in app/globals.css", () => {
  const block =
    /\/\* personality:start [^*]*\*\/\n\/\* personality-data (\{.*\}) \*\/\n([\s\S]*?)\/\* personality:end \*\//;

  it("is there once, after the colours, with its choice as data", () => {
    const found = block.exec(globals);
    expect(
      found,
      "the factory's personality block is missing from app/globals.css",
    ).not.toBeNull();
    expect(globals.split("personality:start")).toHaveLength(2);
    expect(globals.indexOf(":root")).toBeLessThan(found!.index);
    const choice = JSON.parse(found![1]) as {
      app: Record<string, string | null>;
      overrides: unknown[];
    };
    expect(Object.keys(choice.app)).toEqual([
      "depth",
      "density",
      "corners",
      "motion",
      "type",
    ]);
  });

  it("sets every token the classes read", () => {
    const body = block.exec(globals)![2];
    for (const token of [
      "shadow-sm",
      "shadow-base",
      "shadow-md",
      "shadow-lg",
      "density",
      "motion",
      "type-scale",
    ]) {
      expect(body).toContain(`--${token}:`);
    }
  });
});

describe("one page, one kind of element", () => {
  it.each([
    ["button", "button"],
    ["card", "card"],
    ["input", "field"],
    ["textarea", "field"],
    ["select", "field"],
    ["table", "table"],
    ["tabs", "tabs"],
    ["dropdown-menu", "menu"],
    ["select", "menu"],
    ["dialog", "dialog"],
  ])("components/ui/%s.tsx is marked part-%s", (file, part) => {
    expect(read(`components/ui/${file}.tsx`)).toContain(`"part-${part} `);
  });

  it("every home page section is marked", () => {
    for (const file of ["Hero", "HeroSplit"]) {
      expect(read(`components/homepage/${file}.tsx`)).toContain('"part-hero ');
    }
    for (const file of [
      "CTA",
      "FAQ",
      "Features",
      "FooterSection",
      "Pricing",
      "Testimonials",
    ]) {
      expect(read(`components/homepage/${file}.tsx`)).toContain(
        '"part-section ',
      );
    }
  });

  it("the page marker is the first element in <body>", () => {
    const layout = read("app/layout.tsx").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
    expect(layout).toMatch(/<body[^>]*>\s*<LookPage \/>/);
  });

  it("the marker carries the route, never the id", async () => {
    vi.doMock("next/navigation", () => ({
      usePathname: () => "/dashboard/clients/42",
      useParams: () => ({ id: "42" }),
    }));
    const { LookPage } = await import("@/components/LookPage");
    expect(renderToStaticMarkup(LookPage())).toBe(
      '<div hidden="" data-look-page="/dashboard/clients/[id]"></div>',
    );
  });

  it.each([
    ["/", {}, "/"],
    ["/dashboard/", {}, "/dashboard"],
    ["/clients/clients", { id: "clients" }, "/clients/[id]"],
    ["/a/1/b/1", { one: "1", two: "1" }, "/a/[one]/b/[two]"],
    ["/docs/a/b", { path: ["a", "b"] }, "/docs/[...path]"],
    ["/p/J%C3%B6rg", { name: "Jörg" }, "/p/[name]"],
    ["/p/%E0%A4%A", { name: "x" }, "/p/%E0%A4%A"],
    ["/p", { gone: undefined }, "/p"],
  ])("%s is %s", (path, params, route) => {
    expect(routeOf(path, params as Record<string, string>)).toBe(route);
  });
});
