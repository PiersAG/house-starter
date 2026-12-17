// How the app's name is split into its two parts, and the small picture on the browser tab
// (app-business-core issue 1563). Everything drawn here comes from the generated
// lib/brand.ts; only the name is the app's own. The factory draws the same thing in its
// dashboard by the same rules (dashboard/lib/iteration/brand.mjs). docs/wordmark.md.

import { brand, initials } from "@/lib/brand";

/**
 * A name in two parts, for a wordmark in two colours: the first word and the rest; else cut
 * at a capital inside the word (K9Coach); else all of it as the second part.
 */
export function splitName(name: string): [string, string] {
  const space = name.indexOf(" ");
  if (space > 0) return [name.slice(0, space), name.slice(space)];
  const inner = /^(.*?[^A-Z])([A-Z][a-z].*)$/.exec(name);
  return inner ? [inner[1], inner[2]] : ["", name];
}

/** The letter the mark shows: the first A to Z or 0 to 9 in the name, or "". */
export function initialOf(name: string): string {
  return /[A-Z0-9]/.exec(name.normalize("NFD").toUpperCase())?.[0] ?? "";
}

/**
 * The browser-tab picture as an address the page carries itself, so it needs no file and no
 * public route. A name with no letter we can draw gets the plain coloured square.
 */
export function faviconUrl(name: string): string {
  const { tile, icon } = brand;
  const letter = icon ? undefined : initials[initialOf(name)];
  const paint = icon?.line
    ? `fill="none" stroke="${tile.ink}" stroke-width="${icon.line}" stroke-linecap="round" stroke-linejoin="round"`
    : `fill="${tile.ink}"`;
  const drawing = icon
    ? `<path transform="translate(6 6) scale(${20 / icon.box})" ${paint} d="${icon.d}"/>`
    : letter
      ? `<path ${paint} d="${letter}"/>`
      : "";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">` +
    `<rect width="32" height="32" rx="${tile.corner}" fill="${tile.colour}"/>${drawing}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
