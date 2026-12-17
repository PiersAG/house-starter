import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { getAppName } from "@/lib/branding";
import { faviconUrl } from "@/lib/brand-mark";
import { Wordmark } from "@/components/Wordmark";
import { LookPage } from "@/components/LookPage";
import { OfflineNotice } from "@/components/OfflineNotice";
import { ErrorReporter } from "@/components/ErrorReporter";
import { errorTrackingConfig } from "@/config/error-tracking";
import { errorTrackingTarget } from "@/lib/observability/sentry-dsn";
import { tapToolOn } from "@/lib/tap-tool";
import { TapToolLoader } from "@/components/tap-tool/TapToolLoader";
import { themeFontClassName } from "./fonts";
import "./globals.css";

// Title comes from the owner-set app name (settings registry), neutral
// fallback otherwise — never a hardcoded template brand. See lib/branding.ts.
export async function generateMetadata(): Promise<Metadata> {
  const appName = await getAppName();
  // The browser-tab picture is made from the name too, inside the page itself, so there is
  // no file to keep in step and no public route (docs/wordmark.md).
  return { title: appName, icons: { icon: { url: faviconUrl(appName), type: "image/svg+xml" } } };
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Reading a request header forces this layout to render dynamically per
  // request, which in turn causes Next.js to inject the middleware-issued
  // nonce into its framework <script> tags. Without this read, pages are
  // statically prerendered, no nonce is attached, and the CSP set in
  // middleware.ts blocks every script.
  await headers();
  const appName = await getAppName();

  return (
    // themeFontClassName sets the theme's font variables on <html>, so every
    // page and portal below reads them through tailwind.config.ts (LNF.08).
    <html lang="en" className={themeFontClassName}>
      <body className="bg-background text-text-primary">
        {/* First in <body>, so one page can have its own personality settings
            (app-business-core issue 1562, docs/personality.md). */}
        <LookPage />
        <OfflineNotice />
        {/* Browser errors to Sentry, through the app's own /api/error-report —
            mounted only while error tracking is on and connected (issue 761). */}
        {errorTrackingTarget() ? (
          <ErrorReporter maxReportsPerPage={errorTrackingConfig.browserMaxReportsPerPage} />
        ) : null}
        {/* The app's name, once for every page (app-business-core issue 1563). */}
        <header className="border-b border-border px-4 sm:px-6">
          <Link href="/" prefetch={false} className="inline-flex min-h-11 max-w-full items-center py-2">
            <Wordmark name={appName} />
          </Link>
        </header>
        {children}
        {/* Tap to change (app-business-core issue 418): on a preview deployment only,
            read at request time, never in a live app (lib/tap-tool.ts). */}
        {tapToolOn(process.env) ? <TapToolLoader /> : null}
        <footer className="border-t border-border py-6 text-center text-sm text-text-secondary">
          <a href="/contact" className="underline underline-offset-4">Contact</a>
        </footer>
      </body>
    </html>
  );
}
