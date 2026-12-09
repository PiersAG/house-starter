import type { Config } from "tailwindcss";
import forms from "@tailwindcss/forms";
import containerQueries from "@tailwindcss/container-queries";
import plugin from "tailwindcss/plugin";

/* ── THE RESPONSIVE FOUNDATION (card 2.3.15) ──────────────────────────────────
 *
 * Read docs/responsive.md before writing UI code. The short version:
 *
 *   COMPONENTS ASK THEIR CONTAINER, PAGES ASK THE VIEWPORT.
 *   A component that reflows on `md:` is guessing — it assumes it occupies the
 *   whole viewport, and it breaks the moment somebody drops it in a sidebar, a
 *   two-column grid, or a modal. Container variants (`@sm:`, `@md:`, `@[30rem]:`)
 *   ask the only question that is actually answerable locally: how much room do
 *   *I* have? Viewport media queries (`sm:`, `md:`) are reserved for the
 *   top-level page skeleton, which genuinely is the viewport.
 *
 *   TYPE AND SPACING ARE FLUID, NOT STEPPED.
 *   `fluid()` below emits a clamp() that interpolates smoothly between a small
 *   and a large viewport, so there is no snap at a breakpoint and no need to
 *   restate a size at every screen width.
 *
 * WHY THIS LIVES HERE AND NOT IN globals.css: agents/build-init.py OVERWRITES
 * app/globals.css with the generator's output for every new app, but never
 * touches this file. A scale defined as custom properties in globals.css would
 * silently vanish from every generated product. Defined here, it is inherited.
 *
 * This layer is ADDITIVE. Every existing `sm:`/`md:` class keeps working exactly
 * as before; nothing was removed.
 */

/** The viewport range the fluid scale interpolates across, in px. */
const FLUID_MIN_VW = 320;
const FLUID_MAX_VW = 1280;

/**
 * A smoothly interpolating size.
 *
 * `minPx` is the size at a 320px viewport, `maxPx` the size at 1280px. Between
 * them the value tracks the viewport linearly; outside them it is clamped.
 *
 * ── THE CEILING IS A ZOOM ALLOWANCE, NOT A DESIGN SIZE (WCAG 1.4.4) ─────────
 * The obvious way to write this is `clamp(min, fluid, max)` with `max` set to
 * the intended large-screen size. That quietly breaks text resizing: the `vw`
 * term does not grow when a user raises their browser's font size, so the rem
 * terms grow, hit `max`, and stop. Text that must reach 200% caps out far below
 * it, and the failure is invisible to anyone not testing at zoom.
 *
 * So the third argument is NOT the design size — it is `2 x minPx`, pure
 * headroom, and `assertZoomHeadroom` refuses any step where the design size
 * would collide with it. At a 1280px viewport the middle term is what renders
 * (that is the design size); the ceiling only ever binds once the user has
 * zoomed, which is precisely when it should stop binding.
 */
function fluid(minPx: number, maxPx: number): string {
  assertZoomHeadroom(minPx, maxPx);
  const slope = (maxPx - minPx) / (FLUID_MAX_VW - FLUID_MIN_VW);
  const interceptRem = (minPx - slope * FLUID_MIN_VW) / 16;
  const vw = +(slope * 100).toFixed(4);
  const round = (n: number) => +n.toFixed(4);
  return `clamp(${round(minPx / 16)}rem, ${round(interceptRem)}rem + ${vw}vw, ${round((minPx * 2) / 16)}rem)`;
}

/** A step whose large-screen size is at or above its own zoom ceiling would be
 *  clipped at wide viewports — a design bug and an accessibility one at once.
 *  Fail the build rather than ship a size that silently renders too small. */
function assertZoomHeadroom(minPx: number, maxPx: number): void {
  if (maxPx > minPx * 2) {
    throw new Error(
      `fluid(${minPx}, ${maxPx}): the large size exceeds the 2x zoom ceiling ` +
        `(${minPx * 2}px). Raise the min or lower the max — do not raise the ` +
        `ceiling, which is what keeps text resizable to 200% (WCAG 1.4.4).`,
    );
  }
}

/** The fluid type scale: step -> [size at 320px, size at 1280px, line-height].
 *  Exported so tests read the same numbers the tokens are built from. Each pair
 *  stays inside its 2x zoom ceiling — see fluid(). */
export const FLUID_TYPE: Record<string, [number, number, string]> = {
  xs: [13, 14, "1.5"],
  sm: [14, 15, "1.5"],
  base: [16, 18, "1.6"],
  lg: [18, 21, "1.5"],
  xl: [21, 25, "1.4"],
  "2xl": [25, 31, "1.3"],
  "3xl": [30, 42, "1.2"],
  "4xl": [35, 56, "1.1"],
};

/** System stacks — what renders before a theme font loads, or if it never does.
 *  Tailwind's own defaults, so an app with no theme fonts looks exactly as the
 *  template did before fonts became themeable. */
const SYSTEM_SANS =
  'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"';
const SYSTEM_MONO =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';

/**
 * The typography TOKENS, on :root (card LNF.08, A2).
 *
 * WHY A FALLBACK INSIDE EVERY var(). A font-family whose var() points at an
 * undefined custom property is "invalid at computed-value time": the browser
 * drops the whole declaration and the text inherits the initial font — a
 * SERIF, on every page, with no error. app/fonts.ts always defines the theme
 * variables, but a fallback in the var() means a missing or renamed font file
 * degrades to the system stack instead of to Times.
 *
 * WHY HERE AND NOT IN globals.css: the same reason as the fluid scale above —
 * build-init overwrites app/globals.css with the design stage's output for
 * every app, and never touches this file.
 */
export const TYPOGRAPHY_TOKENS: Record<string, string> = {
  "--font-sans": `var(--font-theme-sans, ui-sans-serif), ${SYSTEM_SANS}`,
  "--font-display": `var(--font-theme-display, var(--font-theme-sans, ui-sans-serif)), ${SYSTEM_SANS}`,
  "--font-mono": SYSTEM_MONO,
  ...Object.fromEntries(
    Object.entries(FLUID_TYPE).map(([step, [min, max]]) => [`--text-fluid-${step}`, fluid(min, max)]),
  ),
};

const typography = plugin(({ addBase }) => {
  addBase({
    ":root": TYPOGRAPHY_TOKENS,
    // Headings take the theme's display face by default, so a theme with a
    // separate heading font shows it with no class on every <h1>.
    "h1, h2, h3, h4, h5, h6": { fontFamily: "var(--font-display)" },
  });
});

const config: Config = {
  content: [
    "./pages/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./app/**/*.{ts,tsx}",
    // `lib/` is scanned too (card 2.3.50). Class names now live there —
    // lib/table/responsive-columns.ts holds the column-priority classes — and
    // Tailwind only emits a class it has literally seen. Leave lib/ out and the
    // rule is defined, imported, applied to the element, and produces no CSS:
    // no error, no warning, the column just never comes back. A test pins this
    // glob to that file so the two cannot drift apart.
    "./lib/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      // All colours reference CSS custom properties — never hardcode values here.
      // Token values live in app/globals.css and are generated by build-design.py.
      //
      // COLOUR FORMAT CONTRACT — hsl(var(--token)) wrapping a CHANNEL TRIPLET.
      // The tokens in globals.css hold bare HSL channels ("224.3 76.3% 48%"),
      // NOT hex, and every mapping here wraps them in hsl(). The two halves are
      // one decision: a hex token under this mapping yields hsl(#1d4ed8), which
      // is invalid CSS and renders nothing at all.
      //
      // Why not the simpler `var(--primary)` holding hex (the previous scheme):
      // Tailwind cannot inject an alpha channel into an already-opaque value, so
      // every opacity modifier — bg-primary/50, ring-accent/20 — was SILENTLY
      // DROPPED. No rule was emitted, the colour simply did not apply, and
      // nothing warned. Measured, not assumed: under the old mapping a build
      // containing bg-primary/50 emitted zero bytes for it; under this one it
      // emits `hsl(var(--primary) / 0.5)`. tests/unit/design-tokens.test.ts pins
      // that so the regression cannot come back.
      //
      // This is also the convention shadcn/ui's own Tailwind v3 template uses,
      // so components copied in from it work against these tokens unmodified.
      // The DEFAULT/foreground nesting is shadcn's shape. `bg-primary` still
      // resolves via DEFAULT exactly as before, and `text-primary-foreground`
      // becomes available for components that need the paired text colour.
      //
      // ONE SEMANTIC COLLISION TO KNOW ABOUT, for card 2.3.3 (the seed):
      // shadcn uses `--accent` for a SUBDUED hover background (its own default
      // is roughly slate-100), with dark --accent-foreground text on it. In
      // this palette --accent is a VIVID brand colour. We keep our meaning,
      // because generated apps already use accent as a brand fill and changing
      // it would break them. The consequence is that shadcn components which
      // use `bg-accent` for hover states (dropdown items, command menus,
      // calendar cells) will render a vivid hover instead of a subtle one.
      // Fix at seed time by changing those copied components to `bg-muted` —
      // a one-word edit per component, and cheap precisely because copy-in
      // means we own the source. Do NOT "fix" it by redefining --accent.
      colors: {
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        surface: "hsl(var(--surface))",
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        link: "hsl(var(--link))",
        "text-primary": "hsl(var(--text-primary))",
        "text-secondary": "hsl(var(--text-secondary))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
      },
      // --radius is a LENGTH, so it is used bare — never hsl()-wrapped.
      // lg resolves to 0.5rem and md to 0.375rem, both identical to Tailwind's
      // defaults, so nothing already built changes shape. sm moves from
      // 0.125rem to 0.25rem; `rounded-sm` is unused in this template.
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },

      /* ── Fluid type ────────────────────────────────────────────────────────
         Added ALONGSIDE Tailwind's own scale, never replacing it: `text-sm`,
         `text-lg` and friends are untouched, so nothing already built shifts.
         Reach for `text-fluid-*` in new UI.

         Each step reads a TOKEN, `--text-fluid-<step>` (card LNF.08, A2), the
         same way every colour reads `--<colour>`. The token's value is the
         clamp() from FLUID_TYPE above, set on :root by the typography plugin
         (also above) — so it reaches every generated app even
         though build-init overwrites app/globals.css. An app or theme that
         wants a different scale sets the token in its own :root (later in the
         stylesheet, so it wins); nothing here has to change. */
      fontSize: Object.fromEntries(
        Object.entries(FLUID_TYPE).map(([step, [, , lineHeight]]) => [
          `fluid-${step}`,
          [`var(--text-fluid-${step})`, { lineHeight }],
        ]),
      ),

      /* ── Font families (card LNF.08, A2 — typography is half of a theme) ────
         Every family reads a TOKEN, never a hardcoded name. The tokens are set
         on :root by the typography plugin above, and each one first asks for
         the font the applied THEME loads (app/fonts.ts sets
         --font-theme-sans / --font-theme-display on <html>), then falls back
         to the system stack. So:
           font-sans     — body text (also the page default, via preflight)
           font-display  — headings (h1–h6 get it by default, see the plugin)
           font-mono     — code and keys; system monospace, not themed
         Change an app's fonts by applying a different theme, not by editing
         this file or importing a font in a component. */
      fontFamily: {
        sans: "var(--font-sans)",
        display: "var(--font-display)",
        mono: "var(--font-mono)",
      },

      /* ── Fluid spacing ─────────────────────────────────────────────────────
         Usable anywhere Tailwind takes a spacing value — p-, m-, gap-, space-.
         Same additive rule: the numeric scale (p-4, gap-2) still works. */
      spacing: {
        "fluid-3xs": fluid(4, 5),
        "fluid-2xs": fluid(8, 10),
        "fluid-xs": fluid(12, 16),
        "fluid-sm": fluid(16, 21),
        "fluid-md": fluid(24, 32),
        "fluid-lg": fluid(32, 42),
        "fluid-xl": fluid(48, 64),
        "fluid-2xl": fluid(64, 96),
      },

      /* ── Named container sizes ─────────────────────────────────────────────
         The plugin ships @sm…@7xl already. These name the two boundaries this
         template actually reasons about, so a component says WHY it rearranges
         rather than restating a magic number:
           compact — below this a horizontal row of controls stops fitting
           roomy   — at or above this there is room for a side-by-side layout */
      containers: {
        compact: "24rem", // 384px
        roomy: "40rem", // 640px
      },
    },
  },
  plugins: [forms, containerQueries, typography],
};

export default config;
