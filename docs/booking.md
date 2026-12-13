# Booking

The `booking` capability (app-business-core issue 371; spec
`wiki/specs/booking-requirement-spec.md` in app-business-core): an owner's clients book
sessions themselves from the owner's real availability, pay for them through the owner's
own Stripe account, and cancel or move them by the owner's rules.

Off in the template. An app's brief or archetype switches it on in
`config/capabilities.ts`; while it is off every route under `/api/bookings` and the page
`/dashboard/bookings` answer 404 — the clients' links, the calendar feed and the open
booking page included.

**Built.** Booking's one Stripe call of its own, the refund
(`lib/booking/stripe-calls.ts`), is listed in the restricted key's permission list
(`lib/billing/permissions.ts`: Refunds, Write) and runs on the owner's connected account,
once per booking. Every CI run with the template's real Stripe test key pays, confirms,
cancels and refunds bookings on Stripe's test mode through the app's own code
(`tests/integration/booking-refund.test.ts`).

Two proofs run only when started on purpose (app-business-core issue 1462):

- **A hold lapsing in the wild** (spec §7 items 2 and 4): a CI run started by hand with
  `booking_lapse_proof` waits, in real time, past a real held booking and an approved
  request's payment window (the owner's shortest, one hour), reads Stripe closing each
  payment page by itself, and checks the app shows each booking released and lets another
  client take the time (`tests/integration/booking-hold-lapse.test.ts`, over an hour).
- **No double booking on a hosted database** (spec R1, B5; issue 747): the factory's database
  job (app-business-core `k9coach-db-migrate.yml`, mode `booking_proof`) gives a one-hour
  token for the template's Turso preview database `house-starter-preview`, and
  `tests/integration/booking-hosted-overlap.test.ts` sends overlapping bookings at the same
  moment on separate connections: one is stored, the rest are refused by the trigger, and
  through the app the second client is told the time was just taken.

## What the owner sets up (Bookings page)

- **Services** (A1): name, length, price (empty for free) and places per session — more
  than one makes it a class. A priced service needs client payments switched on
  (`docs/client-payments.md`): the money goes straight to the owner's own Stripe account.
- **Weekly availability** (A2): day, from and until on the owner's own clock (their stored
  time zone), whether clients book straight away and pay or ask first, where (the owner's
  premises, video, the client's address), gaps before and after, and optionally only one
  service. A mixed week is the normal case.
- **Time off** (A5): one-off blocked-out times.
- **Clients and links** (policy 1): booking is for the clients the owner adds. Each gets a
  private booking link (`/api/bookings/c/<token>`). The owner can also make a calendar feed
  link (`/api/bookings/ics/<token>`, A4: subscribe to it from Google, Outlook or Apple
  Calendar) and an open booking link (`/api/bookings/p/<token>`), which takes bookings only
  while `booking.access` is `public`.
- **Book a client in by hand** (E3), and approve, decline or cancel bookings (E2); a
  cancelled class session pays back every seat (policy 7).

The rules are settings (`lib/settings/booking.settings.ts`): who can book, gaps, minimum
notice, how far ahead, how long a paid slot is held (60 minutes), how long an approved
request is held for payment (24 hours), the cancellation cutoff (24 hours), whether
clients may move a booking, and the class-cancel refund (factory-locked on).

## What a client does (their private link)

No sign-in. They see the owner's free times in their own time zone and book one:

- **Book straight away, paid** (B2–B4): the slot is held while they pay on Stripe's own
  page (card details never touch the app); the page closes when the hold ends. The booking
  is confirmed when Stripe's notice that the payment landed arrives. Unpaid, the hold lapses
  and the slot is free again.
- **Free service**: confirmed at once.
- **Ask first** (C1–C3): a request (with their address for a session at their premises);
  the owner approves (the slot is held 24 hours for payment, the client is emailed) or
  declines.
- **Cancel** (policy 2): outside the cutoff a paid booking is paid back in full; inside it,
  not at all. **Move** (policy 3): outside the cutoff, to another free time; the payment
  carries over.

Each client may have at most three bookings waiting (held or requested) at once, and the
public routes are rate-limited per address (`config/rate-limits.ts`, `bookings.client`).

## No double booking

Two database triggers (`lib/booking/sql.ts`) refuse a booking that would overlap another
held or confirmed booking of the same owner, on insert and on update, comparing the
session with its gaps. libSQL lets one writer change a database at a time, so two people
booking the same slot at the same moment cannot both get it: the second sees "That time
was just taken". Seats of one class share their time up to the class's capacity. A
payment that lands after its hold ended confirms the booking if the slot is still free,
and is paid back if someone else has it now.

## Emails

Confirmations, cancellations, an approved request's payment prompt and a late payment's
refund go to the client and the owner through the app's one notice policy
(`lib/comms/notify.ts`, kind `confirmation`) and the background queue. A reminder a day
before goes only when messaging is on and the client has `comms.reminders_enabled` on, and
the queue is on; it is held past the client's quiet hours and not sent if the booking was
cancelled or moved.

## Where the code is

- `lib/booking/` — tables and triggers (`schema.ts`, `sql.ts`), slot generation
  (`slots.ts`, a pure function), the store (`store.ts`), policies (`policy.ts`), input
  rules (`input.ts`), links (`links.ts`), payment (`payment.ts`, on client payments'
  requests and pages), owner and client actions (`owner.ts`, `client.ts`), emails and
  reminders (`notify.ts`), the client's page (`client-page.ts`) and the calendar feed
  (`ics.ts`).
- `app/api/bookings/` — the owner's set-up, manual booking and actions; the client's link,
  the open page and the calendar feed. Stripe's payment notice arrives at client payments'
  webhook (`app/api/payments/webhook`), which confirms the booking.
- `app/dashboard/bookings/` — the owner's page.
- Tables: `booking_links` (catalog); `booking_services`, `booking_rules`,
  `booking_blocks`, `booking_clients`, `bookings` (each workspace's own database). Payments
  are `payment_requests` rows, so they show on the payments board.
- Tests: `tests/unit/booking-slots.test.ts` (slots, clock changes),
  `tests/unit/booking-guard.test.ts` (the triggers, with simultaneous writers on separate
  connections; runs with the switch on and off), `tests/unit/booking-service.test.ts`
  (every flow against a simulated Stripe) and `tests/unit/booking-both-states.test.ts`.
