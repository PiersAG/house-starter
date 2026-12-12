# Front-end performance: slow connections, memory, animation, download size

app-business-core issue 765, from Matt Murphy #297 ("AI can build beautiful UI in 10
minutes but here's what it can't do"). Every app built from this template inherits all
of it; each line below fails CI when broken.

| Requirement (word for word) | What holds it | Where |
|---|---|---|
| "performance optimization for slow connections" | On the slow connection (2 s a round trip, 50 kB a second, a processor slowed four times), a first visit to `/`, `/login` and `/signup` shows its main content within 8 s (LCP), jumps by no more than 0.1 (CLS) and downloads at most 256 kB; on an ordinary connection, Google's "good" thresholds (LCP 2.5 s, CLS 0.1, INP 200 ms). Fonts load `display: "optional"`, so a slow connection never redraws the page when the font arrives. | `tests/awkward/performance.spec.ts` (Chromium projects, two of them slow); `app/fonts.ts` |
| "state management that doesn't leak memory" | Every effect that starts a listener, timer, observer, connection or subscription returns the clean-up that stops it (the whole app is read with the TypeScript parser). In the browser, 10 rounds of trips between the signed-in pages may grow memory by at most 2 MB and listeners and page elements by almost nothing. | `scripts/check-effect-cleanup.ts`, `tests/unit/front-end-performance.test.ts`; `tests/awkward/performance.spec.ts` |
| "animation performance" | Only properties the graphics processor can move without laying the page out again are animated or transitioned: no `transition-all`, no transition or keyframes of a size, position, margin or padding. Typing answers within the INP budget (500 ms on the slow processor). People who ask for less motion get none (`app/globals.css`). | `scripts/check-animations.ts`, `tests/unit/front-end-performance.test.ts`; `tests/awkward/performance.spec.ts` |
| "bundle size optimization" | Every page's first load, layouts included, compressed, within its budget (scripts 160 kB, of which 64 kB its own; shared scripts 120 kB; styles 32 kB). The "More" menu's library loads only when a nav has a "More" menu. | `scripts/check-bundle-size.ts`, CI step "Every page within its download budget"; `components/AppNav.tsx` |

Budgets and what they were measured from: `config/performance-budgets.ts`.

## What it found when it was built (2026-12-12)

- **The sign-up page jumped on a slow phone** (layout shift 0.14, over the 0.1 limit):
  the page drew in the fallback font and redrew a second later when the theme's font
  arrived, changing the card's height. The factory's font writer (and so every app's
  `app/fonts.ts`) now loads fonts `display: "optional"`: 0 on every page and device.
- **Every signed-in page downloaded the menu library** (about 30 kB compressed) for a
  "More" menu that only appears with six or more destinations. It now loads only then:
  the largest page went from 149 kB to 120 kB of scripts.
- **The tabs component transitioned `all`.** It now transitions only colour and
  shadow.
- Next.js's own "First Load JS" column leaves out layouts; the check counts them.

## Running it

```
npm run build
npm run check:bundle-size
npx vitest run tests/unit/front-end-performance.test.ts
E2E_PREBUILT=1 npx playwright test tests/awkward/performance.spec.ts --project=awkward-chromium --project=awkward-android-2019-slow
```

## When an app goes over

Make it smaller first: load the heavy part with `next/dynamic` where it is used, import
only what is used from a library, serve images through `next/image` at the size shown.
Raising a budget is a decision recorded beside it in `config/performance-budgets.ts`,
with the reason; the budget is what a customer on a slow phone pays in seconds.
