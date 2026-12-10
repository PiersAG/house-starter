# Client payments

The `payments` capability (app-business-core issue 401; spec
`wiki/specs/billing-gap-fill-spec.md` in app-business-core, WP2–WP5): an owner's
clients pay the owner, through Stripe, straight into the owner's own Stripe account.
It is not the owner's subscription to the app (`subscription_billing`, a kernel switch
that is always on) — the two never share an account, a webhook or a table.

Off in the template. An app's brief or archetype switches it on in
`config/capabilities.ts`; while it is off every route under `/api/payments` and the
page `/dashboard/payments` answer 404.

## What the owner sees

1. **Connect payments.** The payments page offers one button. The app makes a Connect
   *Standard* account for the owner on the app's Stripe account and sends the owner to
   Stripe's own sign-up page, where Stripe collects their identity, bank and tax
   details. The page then shows one of four states: not connected, sign-up not finished,
   payments on, or Stripe needs something (payments or payouts paused).
2. **Raise a payment request** (switched off until payments are on): client, what it is
   for, amount, once or every week or month, an optional reference (for example the
   session it is for). Each request gets its own product and price on the owner's
   account, so checkout never takes a raw amount.
3. **Make payment link.** A manual act: the owner copies the link and sends it. Nothing
   is emailed, chased or reminded automatically. `billing.payment_requests_enabled`
   switches links off.
4. **Payments due.** Every request, most urgent first: *Overdue* (older than
   `billing.overdue_display_days`), *Due soon* (within `billing.due_soon_days` of that),
   *Within terms*, then *Paid* with Stripe's fee and what the owner received. Both lines
   are settings; changing them re-bands the board at once.

The client follows the link (no sign-in), lands on Stripe's hosted payment page on the
owner's account (card details never touch the app), and comes back to a thank-you page.
A repeating request is a mandate: the client agrees once, and each later payment
Stripe collects appears on the board as its own paid row.

The factory takes no share: Standard accounts, direct charges, no application fee.
Stripe now makes a new platform's connected accounts through its Accounts v2 interface,
so the owner's account is made there with what a Standard account was: Stripe's full
dashboard for the owner, Stripe collecting its fees from the owner and carrying the
losses, the owner the merchant of record (`lib/payments/account-params.ts`). Reading
it back, its sign-up link and deleting it stay on the older calls, which Stripe serves
for such an account.

## Setting it up for an app

In the app's own Stripe account (test mode first):

1. **Turn Connect on** (Stripe dashboard → Connect → Get started) and accept Stripe's
   Connect platform terms. Test mode and live mode are separate; live mode is a
   launch-checklist step.
2. **Add a Connect webhook endpoint** (Developers → Webhooks → Add endpoint → *Events
   on Connected accounts*) at `https://<app address>/api/payments/webhook`, for
   `account.updated`, `checkout.session.completed` and `invoice.paid`. Store its signing
   secret as the app's `STRIPE_CONNECT_WEBHOOK_SECRET` (`.env.contract`, source `app`).
   Without it the endpoint answers 500 and logs the error.
3. **Restricted key.** The client-payments rows in step 4 of
   `docs/per-app-stripe-account.md` (Accounts, Products, Prices, PaymentIntents,
   Invoices), granted for connected accounts too.
4. Switch `payments` on in `config/capabilities.ts`.

## Where the code is

- `lib/payments/` — the rules: account states, the board's bands, amounts, links,
  requests, the Connect notice handler, and the Stripe calls
  (`stripe-calls.ts`, listed in `lib/billing/permissions.ts`).
- `app/api/payments/` — connect (start, return, refresh), requests, payment links, the
  client's pay page and the Connect webhook.
- `app/dashboard/payments/` — the owner's page.
- Tables: `payment_accounts`, `payment_links`, `payment_events` (catalog) and
  `payment_requests` (each workspace's own database); booking writes its payments to
  `payment_requests` too.
- Tests: `tests/unit/payments-*.test.ts` (a simulated Stripe, both switch states) and
  `tests/integration/client-payments.test.ts` (real Stripe test mode, run by CI when
  started with `client_payments_proof`).

## The proof on real Stripe

The unit tests use a simulated Stripe. The real check runs the app's own Stripe calls
against Stripe's test mode, on the template's `main`:

1. On the Stripe test account behind the template's test key, Connect is on and one
   connected Standard account has finished Stripe's test sign-up (payments and payouts
   both enabled). That account is the proof's test owner.
2. CI is started by hand with `client_payments_proof` set to true. Its step
   "Client payments proof" runs `tests/integration/client-payments.test.ts`, which
   makes and deletes a Standard account with its sign-up link, then on the test owner
   raises a payment request, opens its one-off and repeating payment pages, takes a
   test card payment on the owner's account and settles the request with Stripe's
   real fee.
3. The step's log ends with `client payments proof: passed`. Started without the real
   test key, or with no signed-up test owner, it fails; it never skips.

On a pull request, or a push, the proof is not run (its suite is skipped), because a
pull request's run has neither Connect nor a signed-up owner. Every run that has the
real test key, pull requests included, does run one part for real: an owner's account
is made with exactly what the app asks Stripe for, read back as sign-up still to do,
given its sign-up link and deleted (log line `client payments check: …`, which also
names the Stripe account the test key belongs to). A change in what Stripe accepts
for that call fails the pull request, not the proof after the merge.
