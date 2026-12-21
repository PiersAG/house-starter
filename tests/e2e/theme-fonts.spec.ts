/**
 * The theme's fonts are really applied (app-business-core card LNF.08, A2).
 *
 * The unit tests pin each link of the chain (app/fonts.ts → <html> class →
 * tokens → Tailwind). This spec looks at the EFFECT in a real browser: the
 * font the theme names is the font the page renders, it was loaded, and it
 * came from the app's own address — no request to Google or anyone else.
 *
 * The family names are read from app/fonts.ts, so the spec holds for every
 * theme the factory writes into a generated app, not only the template's own.
 */
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const fontsFile = readFileSync(resolve(__dirname, "../../app/fonts.ts"), "utf8");

/** `// text font: Source Sans 3` then `const SourceSans3 = localFont({` -> "SourceSans3",
 *  the family name next/font/local gives the page (the const's name). */
function family(role: "text" | "headings"): string | null {
  const m = new RegExp(`// ${role} font: .+\\nconst ([A-Za-z0-9_]+) = localFont\\(`).exec(fontsFile);
  return m ? m[1] : null;
}

const textFont = family("text");
const headingsFont = family("headings") ?? textFont;

test("the page renders in the theme's fonts, served from the app itself", async ({ page, baseURL }) => {
  expect(textFont, "app/fonts.ts declares no text font").toBeTruthy();
  const origin = new URL(baseURL!).origin;
  const outside: string[] = [];
  page.on("request", (r) => {
    const url = r.url();
    if (/^https?:/.test(url) && new URL(url).origin !== origin) outside.push(url);
  });

  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);

  const seen = await page.evaluate(
    ([text, headings]) => {
      const h1 = document.querySelector("h1");
      return {
        body: getComputedStyle(document.body).fontFamily,
        h1: h1 ? getComputedStyle(h1).fontFamily : null,
        textLoaded: document.fonts.check(`16px "${text}"`),
        headingsLoaded: document.fonts.check(`32px "${headings}"`),
        faces: [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family),
      };
    },
    [textFont!, headingsFont!],
  );

  // The computed family starts with the theme's font, not the system stack.
  expect(seen.body.replace(/['"]/g, "")).toMatch(new RegExp(`^${textFont}\\b`));
  if (seen.h1 !== null) {
    expect(seen.h1.replace(/['"]/g, "")).toMatch(new RegExp(`^${headingsFont}\\b`));
  }
  // …and the browser actually has it, not just the name.
  expect(seen.faces.map((f) => f.replace(/['"]/g, ""))).toContain(textFont);
  expect(seen.textLoaded).toBe(true);
  expect(seen.headingsLoaded).toBe(true);
  // No outside request: the files are the app's own (app/fonts/), served from /_next/static/media.
  expect(outside).toEqual([]);
});
