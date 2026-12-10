// Write endpoints the request-token check (lib/csrf.ts, app-business-core issue
// 353) does not cover, with the reason — read by tests/unit/csrf.test.ts (the
// source holds the check) and tests/e2e/csrf.spec.ts (the running app refuses
// another website on every other write endpoint).

/** Write endpoints that need neither check, with the reason. */
export const EXEMPT: Record<string, string> = {
  "app/api/auth/[...nextauth]/route.ts": "Auth.js checks its own CSRF token on sign-in and sign-out (the csrfToken form field).",
  "app/api/billing/webhook/route.ts": "Stripe's servers call it, not a browser; every event's signature is checked against the webhook secret.",
  "app/api/email/events/route.ts": "The email provider's servers call it, not a browser; every report's signature is checked against EMAIL_EVENTS_SECRET.",
  "app/api/csp-report/route.ts": "Browsers send violation reports without cookies; it changes nothing and always answers 204.",
  "app/api/payments/webhook/route.ts": "Stripe's servers call it, not a browser; every Connect notice's signature is checked against the Connect webhook secret (issue 401).",
};

/**
 * Write endpoints not yet checked, with who adds it. The test fails when a
 * listed route already has the check, so each line goes when its change lands.
 */
export const PENDING: Record<string, string> = {
  // Empty: checkout and the billing portal gained the check in Dispatch BD
  // (app-business-core #743).
};
