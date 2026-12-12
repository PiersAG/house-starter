// State that does not leak memory (app-business-core issue 765; Matt Murphy #297:
// "state management that doesn't leak memory"). The usual way a React app leaks is an
// effect that starts something — a listener, a timer, an observer, a connection, a
// subscription — and never stops it: every time the component appears again another
// copy starts, each holding on to the state it closed over, and the page grows heavier
// the longer it stays open.
//
// This reads every component and module under app/, components/ and lib/ with the
// TypeScript parser and reports any `useEffect` / `useLayoutEffect` that starts one of
// the things below and returns no clean-up function. Held by
// tests/unit/effect-cleanup.test.ts on every CI run; the browser test
// tests/awkward/performance.spec.ts measures the same thing on the running app (the
// page's memory, listeners and elements after many trips between pages).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/** Calls that start something an effect must stop. */
export const STARTS = [
  "addEventListener",
  "setInterval",
  "setTimeout",
  "requestAnimationFrame",
  "requestIdleCallback",
  "subscribe",
  "watchPosition",
] as const;

/** Things that, once made, keep running until they are closed. */
export const MADE = [
  "ResizeObserver",
  "IntersectionObserver",
  "MutationObserver",
  "PerformanceObserver",
  "EventSource",
  "WebSocket",
  "BroadcastChannel",
  "Worker",
] as const;

export type EffectProblem = { file: string; line: number; starts: string };

const EFFECTS = new Set(["useEffect", "useLayoutEffect"]);
const STARTS_SET = new Set<string>(STARTS);
const MADE_SET = new Set<string>(MADE);

function calleeName(expr: ts.Expression): string | null {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return null;
}

/** What the effect body starts, if anything (the first one found). */
function startsSomething(body: ts.Node): string | null {
  let found: string | null = null;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n)) {
      const name = calleeName(n.expression);
      if (name && STARTS_SET.has(name)) found = name;
    } else if (ts.isNewExpression(n)) {
      const name = calleeName(n.expression);
      if (name && MADE_SET.has(name)) found = `new ${name}`;
    }
    ts.forEachChild(n, visit);
  };
  visit(body);
  return found;
}

/** True when the effect's own body (not a function inside it) returns a value. */
function returnsCleanup(fn: ts.ArrowFunction | ts.FunctionExpression): boolean {
  if (!ts.isBlock(fn.body)) return true; // `() => start()` returns what start() gives back
  let returns = false;
  const visit = (n: ts.Node): void => {
    if (returns) return;
    if (ts.isFunctionLike(n)) return; // a nested function's return is not the effect's
    if (ts.isReturnStatement(n) && n.expression && !(ts.isIdentifier(n.expression) && n.expression.text === "undefined")) {
      returns = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(fn.body, visit);
  return returns;
}

/** Problems in one source file. */
export function checkEffectSource(file: string, source: string): EffectProblem[] {
  const kind = file.endsWith(".tsx") || file.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const out: EffectProblem[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const name = calleeName(n.expression);
      const fn = n.arguments[0];
      if (name && EFFECTS.has(name) && fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
        const starts = startsSomething(fn.body);
        if (starts && !returnsCleanup(fn)) {
          out.push({ file, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, starts });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function sources(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out; // a folder this app does not have
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sources(full));
    else if (/\.(tsx?|jsx?)$/.test(name) && !/\.d\.ts$/.test(name)) out.push(full);
  }
  return out;
}

/** Every effect in the app at `root` that starts something and never stops it. */
export function checkEffectCleanup(root: string): { checked: number; problems: EffectProblem[] } {
  const list = ["app", "components", "lib"].flatMap((d) => sources(join(root, d))).sort();
  const problems = list.flatMap((full) => checkEffectSource(relative(root, full), readFileSync(full, "utf8")));
  return { checked: list.length, problems };
}
