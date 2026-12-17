"use client";

import { useParams, usePathname } from "next/navigation";
import { routeOf } from "@/lib/look-page";

/**
 * Says which page this is, for the personality settings (issue 1562).
 *
 * It must stay the FIRST element in <body>: app/globals.css reaches a page's
 * settings through `[data-look-page="/route"] ~ *`, every element after this one,
 * which includes menus and dialogs (they are added at the end of <body>). It is
 * hidden and draws nothing. docs/personality.md.
 */
export function LookPage() {
  const route = routeOf(usePathname() ?? "/", useParams());
  return <div hidden data-look-page={route} />;
}
