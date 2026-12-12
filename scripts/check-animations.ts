// Animation performance (app-business-core issue 765; Matt Murphy #297: "animation
// performance"). A browser can move and fade an element on its graphics processor
// (transform, opacity) without working out the page's layout again; animating a size
// or a position (width, height, top, margin, padding …) makes it lay the page out
// again on every frame, which is what turns an animation into a stutter on a slow
// phone. So the app may animate and transition only properties that do not change
// layout, and never `all`, which quietly includes the ones that do.
//
// Reads every stylesheet and every component under app/ and components/ (and the
// Tailwind config), and reports:
//   - a `transition-all` class, or a CSS `transition` / `transition-property` of `all`;
//   - a transition, written as CSS or as a Tailwind `transition-[…]` class, of a
//     layout property;
//   - a `@keyframes` block (CSS or the Tailwind config's `keyframes`) that changes a
//     layout property.
// Held by tests/unit/animation-performance.test.ts, which runs it on the whole app on
// every CI run. People who ask for less motion get none at all (app/globals.css).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** Properties whose change makes the browser lay the page out again. */
export const LAYOUT_PROPERTIES = [
  "width",
  "height",
  "min-width",
  "min-height",
  "max-width",
  "max-height",
  "top",
  "right",
  "bottom",
  "left",
  "inset",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border-width",
  "font-size",
  "line-height",
  "flex-basis",
  "grid-template-columns",
  "grid-template-rows",
] as const;

export type AnimationProblem = { file: string; line: number; found: string; why: string };

const LAYOUT = new Set<string>(LAYOUT_PROPERTIES);
const camelToKebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const isLayout = (prop: string) => LAYOUT.has(camelToKebab(prop.trim()).toLowerCase());

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

/** The properties a CSS transition value names (`opacity 200ms, width 1s` → opacity, width). */
function transitionedProperties(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim().split(/\s+/)[0] ?? "")
    .filter(Boolean);
}

/** Problems in one stylesheet. */
export function checkCss(file: string, css: string): AnimationProblem[] {
  const out: AnimationProblem[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  for (const m of text.matchAll(/(?<![-\w])transition(-property)?\s*:\s*([^;}]+)/g)) {
    for (const prop of transitionedProperties(m[2])) {
      if (prop === "all") {
        out.push({ file, line: lineOf(text, m.index), found: m[0].trim(), why: "transitions `all`, which includes layout properties" });
      } else if (isLayout(prop)) {
        out.push({ file, line: lineOf(text, m.index), found: m[0].trim(), why: `transitions ${prop}, a layout property` });
      }
    }
  }
  for (const m of text.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < text.length && depth > 0) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
      i++;
    }
    const body = text.slice(m.index + m[0].length, i - 1);
    for (const d of body.matchAll(/([\w-]+)\s*:/g)) {
      if (isLayout(d[1])) {
        out.push({ file, line: lineOf(text, m.index), found: `@keyframes ${m[1]}`, why: `animates ${d[1]}, a layout property` });
      }
    }
  }
  return out;
}

/** Problems in one component or script: its Tailwind classes. */
export function checkClasses(file: string, source: string): AnimationProblem[] {
  const out: AnimationProblem[] = [];
  for (const m of source.matchAll(/(?<![\w-])transition-all(?![\w-])/g)) {
    out.push({ file, line: lineOf(source, m.index), found: m[0], why: "transitions `all`, which includes layout properties" });
  }
  for (const m of source.matchAll(/(?<![\w-])transition-\[([^\]\s]+)\]/g)) {
    for (const prop of m[1].split(",")) {
      if (prop === "all" || isLayout(prop)) {
        out.push({ file, line: lineOf(source, m.index), found: m[0], why: `transitions ${prop}${prop === "all" ? "" : ", a layout property"}` });
      }
    }
  }
  for (const m of source.matchAll(/(?<![\w-])\[transition(?:-property)?:([^\]\s]+)\]/g)) {
    out.push(...checkCss(file, `transition:${m[1].replace(/_/g, " ")}`).map((p) => ({ ...p, line: lineOf(source, m.index) })));
  }
  return out;
}

/** Problems in the Tailwind config's own `keyframes`. */
export function checkTailwindKeyframes(file: string, source: string): AnimationProblem[] {
  const out: AnimationProblem[] = [];
  const at = source.search(/\bkeyframes\s*:\s*\{/);
  if (at < 0) return out;
  let depth = 0;
  let i = source.indexOf("{", at);
  const start = i;
  for (; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) break;
  }
  const body = source.slice(start, i);
  for (const d of body.matchAll(/["']?([A-Za-z-]+)["']?\s*:/g)) {
    if (isLayout(d[1])) {
      out.push({ file, line: lineOf(source, start + (d.index ?? 0)), found: "keyframes", why: `animates ${d[1]}, a layout property` });
    }
  }
  return out;
}

function files(dir: string, root: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out; // a folder this app does not have
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...files(full, root));
    else if (/\.(css|tsx?|jsx?|mjs)$/.test(name)) out.push(full);
  }
  return out;
}

/** Every problem in the app at `root`: app/, components/ and tailwind.config.ts. */
export function checkAnimations(root: string): { checked: number; problems: AnimationProblem[] } {
  const list = [...files(join(root, "app"), root), ...files(join(root, "components"), root)].sort();
  const problems: AnimationProblem[] = [];
  for (const full of list) {
    const rel = relative(root, full);
    const text = readFileSync(full, "utf8");
    problems.push(...(full.endsWith(".css") ? checkCss(rel, text) : checkClasses(rel, text)));
  }
  const tw = join(root, "tailwind.config.ts");
  if (existsSync(tw)) problems.push(...checkTailwindKeyframes("tailwind.config.ts", readFileSync(tw, "utf8")));
  return { checked: list.length + (existsSync(tw) ? 1 : 0), problems };
}
