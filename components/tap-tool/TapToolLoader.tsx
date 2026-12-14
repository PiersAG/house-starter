"use client";

// Loads the preview-only tap tool (app-business-core issue 418) on demand, after the
// page has loaded, so it is never part of a page's first download. Rendered by
// app/layout.tsx only when lib/tap-tool.ts tapToolOn() says this is a preview.

import dynamic from "next/dynamic";

const TapTool = dynamic(() => import("./TapTool"), { ssr: false });

export function TapToolLoader() {
  return <TapTool />;
}
