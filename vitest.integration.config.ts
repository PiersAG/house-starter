import { defineConfig } from "vitest/config";
import path from "path";
import { randomBytes } from "node:crypto";

// Integration tests hit real external services (Stripe test mode) and are NOT
// part of the default `vitest run` (that config's `include` is unit-only). They
// run via `npm run test:integration`, and each suite self-skips when its
// credential is absent, so the command is green with or without a real key.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/integration/**/*.{test,spec}.ts"],
    // The background queue seals each job's payload (lib/jobs/seal.ts) with the app's
    // secret-box key; the billing webhook's emails go through the queue (app-business-core
    // issue 1416). A throwaway key made for this run only, never stored.
    env: { MFA_ENCRYPTION_KEY: randomBytes(32).toString("base64") },
    // Real network + Stripe test-clock advances are slow.
    testTimeout: 180_000,
    hookTimeout: 180_000,
    // These suites talk to a shared external account; run them serially.
    fileParallelism: false,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
      // The empty half of `server-only`, as in vitest.config.ts (issue 797).
      "server-only": path.resolve(__dirname, "node_modules/server-only/empty.js"),
    },
  },
});
