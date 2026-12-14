# Tap to change (preview deployments only)

app-business-core issue 418. On an app's **preview** deployment, a "Tap to change"
button sits in the bottom-right corner. The owner taps it, taps the parts of the
page they want changed (each is outlined and listed; a second tap drops it),
can edit a part's own text in place to show the words wanted, says what should
change, and presses **Send to the factory**.

## What it does, and what it never does

- It exists only where `lib/tap-tool.ts` `tapToolOn()` says so: a deployment
  whose `VERCEL_ENV` is `preview`, read by `app/layout.tsx` at request time. A
  live app (`production`) never renders it and never downloads it (it is loaded
  on demand by `components/tap-tool/TapToolLoader.tsx`). The local test server
  can switch it on with `TAP_TOOL_LOCAL=1`, only when not deployed.
- It saves nothing and calls nothing. Text edited in place is put back when the
  part is dropped or the tool closes; the edit is only described in the words
  sent.
- "Send to the factory" opens the factory dashboard's Iterate page for this app
  with the words filled in (`?change=`). The owner signs in there, reads the
  words, presses Send and approves the cost; the change is built through the
  factory's one checked path (its own branch, preview, checks, security review,
  and a human merge).
- The dashboard's address is never written in this repo: the dashboard puts it
  in the preview link's fragment (`#iterate=<address>`), which browsers never
  send to a server. The tool accepts only an `https` address whose path is
  `/iterate` with an app id, and keeps it for the browser tab. With no address,
  the words are copied to the clipboard (or shown to copy by hand).

## Fine controls

Exact colours, corners and sizes are changed in the factory's Iterate page
(its control centre, through the design tokens, with "Reset sandbox" before
submitting). The tap tool does not duplicate it.

Tests: `tests/unit/tap-tool.test.ts` (where it exists, the address it opens, the
words it sends) and `tests/unit/tap-tool-component.test.tsx` (the tool on a page).
