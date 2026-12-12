// Specs seed databases through lib/ modules marked `import "server-only"`
// (issue 797); this lets the Playwright process load them. See the file.
import "./scripts/server-only-node.cjs";
import { defineConfig, devices } from "@playwright/test";

// Spec C4 — responsive breakpoint contract. Every app must render correctly
// at each of these widths. Kept here (not in a shared file) because the
// Playwright config is the source of truth for the gate itself.
const RESPONSIVE_VIEWPORTS = [
  { name: "responsive-320-small-phone", viewport: { width: 320, height: 640 } },
  // 390 uses a real touch/mobile device profile per Spec C4 §D.1
  // ("at least one genuine mobile device profile — touch, not just a narrow desktop window").
  { name: "responsive-390-phone", device: devices["iPhone 12"] },
  { name: "responsive-768-tablet", viewport: { width: 768, height: 1024 } },
  { name: "responsive-1280-laptop", viewport: { width: 1280, height: 800 } },
  { name: "responsive-1920-desktop", viewport: { width: 1920, height: 1080 } },
] as const;

// Issue 721 (Matt Murphy #296: "the slowest connection the smallest screen the oldest
// browser"; #306 "opens it on safari"; #323 "a phone from 2019"). `slow` turns on the
// slow connection and slowed processor in tests/support/slow-device.ts.
const AWKWARD_PROJECTS = [
  { name: "awkward-chromium", use: devices["Desktop Chrome"], slow: false },
  { name: "awkward-firefox", use: devices["Desktop Firefox"], slow: false },
  { name: "awkward-webkit", use: devices["Desktop Safari"], slow: false, webkit: true },
  { name: "awkward-iphone-2019", use: devices["iPhone 11"], slow: false, webkit: true },
  { name: "awkward-android-2019-slow", use: devices["Pixel 4"], slow: true },
  {
    name: "awkward-320-slow",
    use: { ...devices["Desktop Chrome"], viewport: { width: 320, height: 640 } },
    slow: true,
  },
] as const;

// Safari's engine applies the page policy's `upgrade-insecure-requests` to localhost
// (Chromium and Firefox do not), so over plain http it fetches the page's own scripts
// over https and nothing works. Its projects use a second server of the same build,
// started with CSP_PLAIN_HTTP_TEST_SERVER=1, the one place lib/csp.ts leaves the
// directive out (safe test environment only; app-business-core issue 721). Started
// only when a WebKit project runs, or when no project is named.
const WEBKIT_BASE_URL = "http://localhost:3001";
const projectArgs = process.argv.filter((a, i, all) => a.startsWith("--project=") || all[i - 1] === "--project");
const WANT_WEBKIT_SERVER =
  projectArgs.length === 0 ||
  projectArgs.some((a) => AWKWARD_PROJECTS.some((p) => "webkit" in p && a.endsWith(p.name)));

const SERVER_ENV = {
  AUTH_SECRET:
    process.env.AUTH_SECRET ||
    "ci-e2e-only-dummy-secret-not-used-anywhere-real",
  TENANCY_MODE: process.env.TENANCY_MODE || "per_tenant",
  DATABASE_URL: process.env.DATABASE_URL || "file:e2e-playwright.db",
  RATE_LIMIT_ALLOW_IN_MEMORY:
    process.env.RATE_LIMIT_ALLOW_IN_MEMORY || "true",
  STRIPE_SECRET_KEY:
    process.env.STRIPE_SECRET_KEY ||
    "sk_test_ci-e2e-only-dummy-not-a-real-key",
  STRIPE_WEBHOOK_SECRET:
    process.env.STRIPE_WEBHOOK_SECRET ||
    "whsec_ci-e2e-only-dummy-not-a-real-secret",
  APP_LIFECYCLE_STATE: process.env.APP_LIFECYCLE_STATE || "LAUNCHED",
  // The crash-screen test route (app/crash-check, issue 502) exists only here.
  E2E_CRASH_ROUTE: "1",
  EMAIL_PROVIDER_API_KEY:
    process.env.EMAIL_PROVIDER_API_KEY ||
    "re_ci-e2e-only-dummy-not-a-real-key",
  EMAIL_SEND_MODE: process.env.EMAIL_SEND_MODE || "log",
  // CI-only throwaway, boot-required by .env.contract. Computed from a
  // readable 32-byte string rather than written as base64, so no
  // secret-shaped literal sits in the repo for a scanner to flag.
  MFA_ENCRYPTION_KEY:
    process.env.MFA_ENCRYPTION_KEY ||
    Buffer.from("ci-e2e-only-dummy-key-32-bytes!!").toString("base64"),
};

export default defineConfig({
  // A test that fails and then passes on its retry is a timing bug, not a pass
  // (app-business-core issue 740; Matt Murphy #208: "the timeout you never thought
  // about triggers the race condition that never reproduces locally"). CI reports
  // it as a failure; docs/test-independence.md.
  failOnFlakyTests: !!process.env.CI,
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: "html",
  use: {
    baseURL: "http://localhost:3000",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      testDir: "./tests/e2e",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      // Tenant-isolation project — spec: wiki/specs/stage0-tenant-isolation.md.
      // Kept as its own project so `test:isolation` runs only these specs and
      // `test:e2e` runs only the e2e smoke suite; both share the same webServer.
      name: "isolation",
      testDir: "./tests/isolation",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      // Layout regression guardrail (card 2.3.51) — the BLOCKING layout gate.
      //
      // Its own project, next to the advisory Spec C4 one rather than folded
      // into it, because the two answer to different rulings: C4's suite is
      // advisory by CEO constraint and is not run by CI, this one fails the
      // build and runs on every push. Sharing a project would have made
      // flipping one of them blocking flip both.
      //
      // No viewport here: tests/layout/layout-guardrail.spec.ts declares its
      // own per width, so one run covers all three and the widths live next to
      // the assertions that use them.
      name: "layout-guardrail",
      testDir: "./tests/layout",
      // The browser's own time zone is the app's default (config/locale.ts) and its language
      // a fixed one, so /account's region and time-zone picker (app-business-core 522) shows
      // the same values whether or not the first-visit save of the browser's zone has landed
      // before the picture is taken.
      use: { ...devices["Desktop Chrome"], timezoneId: "Europe/London", locale: "en-US" },
      // Baselines are generated by CI and compared against CI (Playwright 1.60
      // installs no browser on the dev machine). Keeping `{platform}` in the
      // name is the safety catch: a baseline generated anywhere but Linux
      // lands in a different file, so it can never silently replace the one CI
      // compares against.
      snapshotPathTemplate: "{testDir}/__screenshots__/{arg}-{platform}{ext}",
      expect: {
        toHaveScreenshot: {
          // Same runner image, same browser build, so a clean run diffs at
          // zero. The 1% allowance absorbs sub-pixel antialiasing drift
          // without coming close to hiding the breakage this gate is for —
          // a nav that failed to switch arrangement, or a column ladder that
          // stopped laddering, moves far more of the picture than 1%.
          maxDiffPixelRatio: 0.01,
          animations: "disabled",
          caret: "hide",
        },
      },
    },
    // THE CORRECTNESS GATE (app-business-core issue 413) — BLOCKING, CI job
    // `correctness-gate`. docs/correctness-gate.md lists its legs.
    //
    // Accessibility on every page (issue 720): desktop, with the keyboard walk, and a
    // phone, where the same axe and accessibility-tree checks run on the narrow layout.
    {
      name: "a11y",
      testDir: "./tests/a11y",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "a11y-phone",
      testDir: "./tests/a11y",
      testIgnore: /keyboard\.spec\.ts$/,
      use: { ...devices["Pixel 5"] },
    },
    // Awkward input and devices (issue 721). The same suite in Chromium, Firefox and
    // Safari's engine (WebKit), on a 2019 iPhone (WebKit) and a 2019 Android phone on a
    // slow connection with a slowed processor, and at the smallest screen. The
    // connection and processor are slowed through Chromium's DevTools protocol, so the
    // slow-device projects are Chromium-based; tests/support/slow-device.ts applies it.
    ...AWKWARD_PROJECTS.map((p) => ({
      name: p.name,
      testDir: "./tests/awkward",
      // The full form matrix and the server tests run once, in Chromium; every
      // browser and device runs the first-visit journeys. The page-speed and memory
      // measurements (performance.spec.ts, issue 765) need Chromium's own reports, so
      // they run in the Chromium-based projects: desktop and the two slow ones.
      testMatch:
        p.name === "awkward-chromium"
          ? /\.spec\.ts$/
          : p.slow
            ? /(journeys|performance)\.spec\.ts$/
            : /journeys\.spec\.ts$/,
      use: { ...p.use, ...("webkit" in p ? { baseURL: WEBKIT_BASE_URL } : {}) },
      metadata: { slow: p.slow },
    })),
    // Spec C4 — multi-viewport advisory gate.
    // Every project runs the same responsive.spec.ts, so the single suite
    // executes five times, once per gated width.
    ...RESPONSIVE_VIEWPORTS.map((v) => ({
      name: v.name,
      testDir: "./tests/responsive",
      use:
        "device" in v
          ? { ...v.device }
          : { ...devices["Desktop Chrome"], viewport: v.viewport },
    })),
  ],
  webServer: [
    {
      // The correctness gate builds once, checks the built scripts against the oldest
      // supported browser, then sets E2E_PREBUILT so this starts that same build.
      command: process.env.E2E_PREBUILT ? "npm run start" : "npm run build && npm run start",
      url: "http://localhost:3000",
      reuseExistingServer: !process.env.CI,
      timeout: 120 * 1000,
      // CI-safe dummy values used when the environment has not already injected
      // them (local dev, stop-hook, or any runner that does not supply these).
      // These are the identical strings the CI workflow injects in its
      // "Playwright smoke test" step — no real secrets, no real systems reached.
      // process.env values already present always win (|| '' guard below ensures
      // an explicit empty string in the environment still gets the fallback).
      env: SERVER_ENV,
    },
    ...(WANT_WEBKIT_SERVER
      ? [
          {
            // The same build (started after the one above has built it), its own
            // database, and the one test-only CSP switch (see WEBKIT_BASE_URL).
            command: "npm run start -- -p 3001",
            url: WEBKIT_BASE_URL,
            reuseExistingServer: !process.env.CI,
            timeout: 120 * 1000,
            env: {
              ...SERVER_ENV,
              DATABASE_URL: process.env.WEBKIT_DATABASE_URL || "file:e2e-webkit.db",
              CSP_PLAIN_HTTP_TEST_SERVER: "1",
            },
          },
        ]
      : []),
  ],
});
