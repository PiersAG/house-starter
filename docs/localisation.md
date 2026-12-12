# Local formats and time zones (app-business-core issue 522)

Matt Murphy #122: the factory sells into the UK, the US, Canada, Australia and New
Zealand, so every app writes dates, times, numbers, money and addresses the way each
customer reads them, and works out every email, reminder and renewal date in the
customer's own time zone.

## The one helper

| Need | Use |
|---|---|
| A date, a time, both | `formatDate`, `formatTime`, `formatDateTime` (`lib/locale/format.ts`) |
| A number, an amount of money (held in the currency's smallest unit, as Stripe holds it) | `formatNumber`, `formatMoney` |
| A postal address, laid out the way its own country writes it | `formatAddress` |
| What the time is somewhere; when a local time happens; the next 09:00 there | `zoneParts`, `zonedTimeToUtc`, `nextLocalTime` (`lib/locale/time-zone.ts`) — correct across clock changes |

Each takes the reader's `LocaleContext` (`{ locale, timeZone }`). A page gets it from
`requestLocaleContext(db, userId)` (`lib/locale/resolve.ts`); an email template's
`render(data, reader)` is given it by the send path, read from the recipient's account
when the email is sent. Text about no reader that must read the same every time (the
dispute evidence sent to Stripe) uses `RECORD_LOCALE_CONTEXT` (British English, UTC).

## Each account's region and time zone

`users.locale` (one of `config/locale.ts` `locales`) and `users.time_zone` (an IANA
zone). The first time a person opens the app signed in, their browser's time zone (and,
with no region stored, the region their browser prefers) is stored; they change both on
`/account`. Until then the app's defaults (`config/locale.ts`, `en-GB`, `Europe/London`)
apply. A page with nothing stored uses the browser's languages and Vercel's
`x-vercel-ip-timezone` header first.

## Emails at a local time

`queueEmail(to, template, data, { userId, atLocalTime: "09:00" })` holds the email until
the next 09:00 on that account's clock (the background queue must be on). Quiet hours
(`lib/comms/notify.ts`) end at their local time the same way.

## Local currency at checkout

With regional prices on (`docs/pricing-options.md`), a region's price is its own Stripe
price and may be in that region's currency; the checkout charges in it. Renewals are
Stripe's: a subscription renews in its own currency on its own anchor, and the renewal and
receipt dates in the app's emails are written on the customer's own calendar.
