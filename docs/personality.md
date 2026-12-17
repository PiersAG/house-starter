# Personality settings

How an app feels beside its theme: **depth** (flat to lifted shadows), **density**
(roomy to compact), **corners** (square to very rounded), **motion** (still to
gentle) and **type size** (heading sizes). Each is one step from a short, vetted
list kept in the factory (`design-library/personality.json` in app-business-core,
issue 1562). The factory proposes the steps from the app's requirements and the
owner of the factory can change them, for the whole app, for one page, for one
kind of element, or for one kind of element on one page.

## Rules

- **Never edit the block between `personality:start` and `personality:end` in
  `app/globals.css`**, and never write a rule of your own against its tokens. The
  factory makes the block again from the choice it holds and refuses one that was
  changed by hand.
- Use the normal classes. They already follow the settings:

| Class | Follows |
|---|---|
| `shadow-sm`, `shadow`, `shadow-md`, `shadow-lg` | depth |
| `p-*`, `m-*`, `gap-*`, `space-*` (numeric and `fluid-*`) | density |
| `rounded-lg`, `rounded-md`, `rounded-sm` | corners |
| `transition-*`, `duration-75` to `duration-300`, `animate-pulse` | motion |
| `text-lg` and larger, `text-fluid-lg` and larger | type size |

- Heights and widths do not follow density, so a 44px control (`min-h-11`) stays
  44px in a compact app. Give a control its height that way, not with padding.
- Reading text (`text-base` and smaller) never changes size.
- Use the components in `components/ui`: their `part-…` class is how one kind of
  element gets its own step. A new card-like surface should be a `Card`.

## How one page gets its own step

`components/LookPage.tsx` is the first element in `<body>` and carries the page's
route. The factory writes `[data-look-page="/dashboard"] ~ *`, which is everything
after it, menus and dialogs included. Keep it first. A narrower choice wins: the
app, then a page, then a kind of element, then a kind of element on a page.

People who ask their device for less motion get none, whatever the motion step
(the reduced-motion block in `app/globals.css`).
