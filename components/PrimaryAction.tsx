// A screen's one main action (app-business-core issue 1301; docs/responsive.md).
//
// Phone-first, on a narrow screen: it stays just above the bottom bar, full width,
// within thumb reach however long the page is. `sticky`, not `fixed`, so it keeps its
// own place in the page and can never cover the last lines of it. Put it LAST in the
// page's main column: it sticks for as long as that column is on screen.
//
// On a wide screen, and in every other layout, it is the button in its normal place.
// The boundary is `roomy` on the page's container, the same one the nav switches on.

import type { ReactNode } from "react";
import { appLayout, type AppLayout } from "@/config/layout";
import { cn } from "@/lib/utils";

export function PrimaryAction({
  children,
  layout = appLayout,
}: {
  /** One button or link: `Button`, or a link styled as one. */
  children: ReactNode;
  /** A seam for tests; an app never passes it. */
  layout?: AppLayout;
}) {
  const phoneFirst = layout === "phone-first";
  return (
    <div
      data-primary-action
      className={cn(
        "mt-6",
        // `bottom-16` is the bar's own height (components/AppNav.tsx, h-16) and the
        // safe-area padding is the bar's too, so the two meet with no gap.
        phoneFirst &&
          "sticky bottom-16 z-30 bg-background pb-[env(safe-area-inset-bottom)] @roomy/page:static",
      )}
    >
      <div
        className={cn(
          "[&>*]:min-h-11",
          phoneFirst && "py-2 [&>*]:w-full @roomy/page:py-0 @roomy/page:[&>*]:w-auto",
        )}
      >
        {children}
      </div>
    </div>
  );
}
