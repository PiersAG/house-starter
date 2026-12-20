// The colours of the few pages the app answers as plain HTML, with no stylesheet to take the
// theme from: a client's private booking and message links. Neutral on purpose, and the
// one place they are written, so the design check can hold every other file to the theme.

export const PLAIN = {
  ink: "#18181b", // design-standard: allow DS-COLOUR a page with no stylesheet cannot read the theme
  muted: "#52525b", // design-standard: allow DS-COLOUR a page with no stylesheet cannot read the theme
  paper: "#ffffff", // design-standard: allow DS-COLOUR a page with no stylesheet cannot read the theme
  border: "#71717a", // design-standard: allow DS-COLOUR a page with no stylesheet cannot read the theme
  hairline: "#d4d4d8", // design-standard: allow DS-COLOUR a page with no stylesheet cannot read the theme
  error: "#b91c1c", // design-standard: allow DS-COLOUR a page with no stylesheet cannot read the theme
} as const;
