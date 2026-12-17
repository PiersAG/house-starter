# The app's name, its browser-tab picture and its icons

An app's wordmark is its name set in the app's own heading font and its theme's colours.
The small picture on the browser tab is made from the name's first letter, or from one icon
that stands for the trade. The app uses one icon set everywhere. All three are chosen in the
factory, on the Requirements page and later on the Iterate page, and reach the app as two
generated files (app-business-core issue 1563).

| File | Holds |
|---|---|
| `lib/brand.ts` | the choice, the name the app was built with, the mark's colours and the heading font's capital letters |
| `components/icons.tsx` | the chosen icon set, with its licence |

## For anyone writing code here

- **Never edit either file.** The factory makes them again from the choice it holds, and its
  design check refuses a changed copy.
- The name is drawn by `<Wordmark name={…} />` (`components/Wordmark.tsx`). `app/layout.tsx`
  already shows it at the top of every page, as a link to the homepage. Do not add a second
  one, and never draw or generate a logo.
- Every icon comes from `@/components/icons`:

  ```tsx
  import { SearchIcon } from "@/components/icons";

  <SearchIcon className="h-4 w-4" />
  ```

  Never install another icon package or draw an icon in a page. If the set has no icon for
  something, use a word. Every set has the same names, so changing the set never breaks a
  page.
- An icon beside text is decoration and is hidden from screen readers. A button or link that
  is only an icon needs its own `aria-label`.

## Where the name comes from

`lib/branding.ts` gives the name the owner set in the settings (`core.app_name`), or else the
name the app was built with. Both the wordmark and the browser-tab picture follow it, so a
new name changes both at once.

## The browser-tab picture

`lib/brand-mark.ts` draws it as a small SVG and `app/layout.tsx` puts it in the page itself,
so there is no file to keep in step and no extra public address. It shows the first A to Z or
0 to 9 in the name, without its accent; a name with none gets the plain coloured square. A
browser that cannot show an SVG picture shows its own.
