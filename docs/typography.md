# Typography — fonts are half of a theme

*app-business-core card LNF.08 (A2). Colour and type are the two halves of a
theme; this page is the type half.*

## Where the fonts come from

Every app's theme names two fonts from the factory's font list
(`design-library/fonts.json` in app-business-core): one for **text** and one
for **headings** (often the same). The factory's design stage writes them into
**`app/fonts.ts`**, the only file that loads a font. The template's own copy is
the `neutral` theme's (Public Sans).

`app/fonts.ts` uses `next/font/local` with the font files in `app/fonts/`: every
font on the factory's list, each with its licence (app-business-core #1618), so
building the app downloads nothing and a theme change rewrites only `app/fonts.ts`.
Only the fonts `app/fonts.ts` names reach a visitor. They are served from the app's own address
(`/_next/static/media/…`), so:

- no visitor's browser ever contacts Google — nothing to add to the security
  policy (`font-src 'self'` already covers it) and no outside party to declare;
- the font is preloaded and has a size-matched fallback, so text does not jump
  when it arrives;
- the build needs network access to Google Fonts (CI and Vercel have it).

## How the page reads them — tokens, never names

`app/layout.tsx` puts `themeFontClassName` on `<html>`. That sets two variables,
`--font-theme-sans` and `--font-theme-display`. `tailwind.config.ts` never names
a font; it reads tokens set on `:root` by its typography plugin:

| Token | Used by | Value |
|---|---|---|
| `--font-sans` | `font-sans`, and the whole page by default | the theme's text font, then the system stack |
| `--font-display` | `font-display`, and every `h1`–`h6` by default | the theme's heading font, else the text font, then the system stack |
| `--font-mono` | `font-mono` | the system monospace stack (not themed) |
| `--text-fluid-<step>` | `text-fluid-<step>` | the fluid size `clamp()` (docs/responsive.md) |

Every theme variable is read **with a fallback inside `var()`**. Without it, a
missing font variable makes the browser drop the whole `font-family` rule and
the page falls back to its initial font — a serif — with no error.

## Rules

- Never edit `app/fonts.ts` by hand and never import `next/font` (or a font
  stylesheet) anywhere else — `tests/unit/theme-fonts.test.ts` fails if you do.
  To change an app's fonts, apply a different theme.
- Use `font-sans`, `font-display` and `font-mono`; never an arbitrary
  `font-[…]` family.
- `tests/e2e/theme-fonts.spec.ts` checks in a real browser that the page renders
  in the fonts `app/fonts.ts` names, that they loaded, and that nothing was
  fetched from another address.
