# Messaging and notifications

The `comms` capability (app-business-core issue 402; spec
`wiki/specs/comms-capability-spec.md` in app-business-core): the owner and their clients
write to each other inside the app. Clients have no account: each reaches their
conversation through a private link.

Built, and off in the template. An app's brief or archetype switches it on in
`config/capabilities.ts`; while it is off every route under `/api/messages` and the page
`/dashboard/messages` answer 404.

## What the owner sees

The Messages page (`/dashboard/messages`):

1. **Conversations**, unread ones first. Opening one marks it read.
2. **Reply** in the open conversation.
3. **New conversation:** the client's name, an optional email, and the first message.
4. **Copy this conversation's link** — to send by hand, for a client with no email or who
   turned email off. Keep it private: anyone with it can read the conversation.
5. **Delete conversation** — its messages, its links and the client's saved preferences go
   (use it for a client's request to delete their data).
6. **Make a contact link** (only while `comms.client_can_initiate` is on) — a link the owner
   shares so a client can start a conversation.

Nothing is sent on a timer and nothing chases: every message is a person's act.

## What the client sees

A plain page at their link, with no sign-in and no script: the conversation, a reply box,
and "Email me when there is a new message". Through the contact link, a short form (name,
optional email, message) that starts a conversation and sends them on to its own link. The
app never emails an address given on that form until the owner writes back.

## Emails

A notice email never includes the message (Matt Murphy #35, "phishing e-mail from your
domain"): only the app's name, a name that keeps to the name rule (letters, numbers,
spaces and `. , ' & ( ) -`, up to 80 characters), and one link the server builds. They go
out through `sendEmail` (`docs/email.md`), so nothing else needs setting up.

- To a client, when the owner writes: only if the client has an email, their channels
  include email (`comms.notify_channels`, the client's own choice on their page, else the
  owner's default), messaging is on, and it is not inside their quiet hours.
- To the owner, when a client writes: if the owner's own `comms.notify_channels` includes
  email.

## Settings (`lib/settings/comms.settings.ts`)

| Key | What it does |
|---|---|
| `comms.direct_messaging_enabled` | Off: nobody can write and nothing is emailed; conversations stay readable. |
| `comms.client_can_initiate` | Off: no contact link, and an old one refuses. |
| `comms.notify_channels` | `["in_app", "email"]` or `["in_app"]`; in-app is always on. |
| `comms.booking_confirmations` | Factory-locked on: a confirmation is never held back by quiet hours. |
| `comms.reminders_enabled` | Off by default. When a client turns it on, booking (app-business-core #371, `docs/booking.md`) emails them a reminder a day before each session, through the background queue (#786). |
| `comms.quiet_hours` | `{"start":"21:00","end":"07:00","timeZone":"Europe/London"}`: no message email inside it: the email is held on the background queue and sent when it ends (#786; with the queue switched off, it is not sent). |

## For other capabilities

`noticeChannels(kind, prefs, now)` in `lib/comms/notify.ts` is the one notice policy:
`confirmation`, `message` or `reminder`. Booking's confirmations use it (`readPrefs`
gives the person's preferences).

## Where the code is

- `lib/comms/` — input rules (`input.ts`), links (`links.ts`), the conversation store
  (`threads.ts`), the notice policy (`notify.ts`), the operations (`service.ts`) and the
  client's page (`client-page.ts`).
- `lib/email/templates/comms.ts` — the two notice emails.
- `app/api/messages/` and `app/dashboard/messages/`.
- Tables: `message_links` (catalog) and `message_threads`, `messages` (each workspace's own
  database).
- Tests: `tests/unit/comms-*.test.ts` (both switch states, the whole flow on real local
  databases, the notice policy and the abuse test).
