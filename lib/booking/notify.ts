// Booking's emails (app-business-core issue 371; booking spec policy 6) and its reminders.
//
// Confirmations and cancellations go to both parties (policy 6), through the app's one notice
// policy (lib/comms/notify.ts noticeChannels, "confirmation") and its one mail path: the
// background queue (lib/jobs/email.ts, issue 786), sent after the answer has gone. A reminder is
// opt-in (P4): by the same policy ("reminder": only when the client has comms.reminders_enabled
// on, a messaging setting, so only while messaging is on) and only with the queue on, as a job
// held until a day before the session. The job opens the booking again when it runs, sends
// nothing if it was cancelled or moved meanwhile, and holds the email past the client's quiet
// hours.

import "server-only";

import { queueEmail } from "@/lib/jobs/email";
import { registerJobKind } from "@/lib/jobs/registry";
import { submitJob } from "@/lib/jobs/queue";
import { jobsConfig } from "@/config/jobs";
import { bookingClientTemplate, bookingOwnerTemplate, type BookingEmailData, type BookingEvent } from "@/lib/email/templates/booking";
import { isCapabilityEnabled } from "@/lib/capabilities/flags";
import { noticeChannels, ownerAccount, quietHoldSeconds, readPrefs, senderName } from "@/lib/comms/notify";
import { getBooking, getService } from "@/lib/booking/store";
import type { Booking } from "@/lib/schema";
import type { BookingDeps, BookingMail } from "@/lib/booking/types";
import { nowOf } from "@/lib/booking/types";
import { getAppName } from "@/lib/branding";
import { canonicalBaseUrl } from "@/lib/app-url";
import { getDb } from "@/lib/db";
import { catalogDb } from "@/lib/catalog";
import { issueBookingLink, linkPath } from "@/lib/booking/links";

/** A reminder goes this long before the session. */
export const REMINDER_BEFORE_MS = 24 * 3_600_000;

type Stores = { tenant: BookingDeps["tenant"]; catalog: BookingDeps["catalog"] };

/**
 * Whether a booking notice may be emailed to this person, by the app's one notice policy
 * (lib/comms/notify.ts noticeChannels: "confirmation" — policy 6, never held by quiet hours).
 * Their preferences are messaging settings, so while messaging is off there are none to read
 * and the email goes (policy 6 is booking's own).
 */
async function mayEmail(stores: Stores, now: number, clientId?: string | null): Promise<boolean> {
  if (!isCapabilityEnabled("comms")) return true;
  const prefs = await readPrefs(stores, clientId ?? undefined);
  return noticeChannels("confirmation", prefs, new Date(now)).has("email");
}

/**
 * A reminder by the same policy ("reminder": only when the client has reminders on): null when
 * it must not be sent, else the seconds to hold it for the client's quiet hours (0: send now).
 */
async function reminderHold(stores: Stores, now: Date, clientId: string | null): Promise<number | null> {
  if (!isCapabilityEnabled("comms") || !jobsConfig.enabled || !clientId) return null;
  const prefs = await readPrefs(stores, clientId);
  if (noticeChannels("reminder", prefs, now).has("email")) return 0;
  return quietHoldSeconds("reminder", prefs, now);
}

/**
 * Tell the client and the owner what happened to a booking. A failed send is reported (the
 * error log) and does not undo the booking: the booking is what matters, and the owner sees
 * it on their page.
 */
export async function tell(
  d: BookingDeps,
  booking: Booking,
  event: BookingEvent,
  opts: { client?: boolean; owner?: boolean; refunded?: boolean } = {},
): Promise<void> {
  const stores = { tenant: d.tenant, catalog: d.catalog };
  const service = (await getService(d.tenant, booking.serviceId))?.name ?? "Your session";
  const owner = await ownerAccount(d.catalog, d.tenantId);
  const base = { appName: d.appName, service, starts: booking.starts, event, refunded: opts.refunded === true };
  try {
    if (opts.client !== false && booking.clientEmail && (await mayEmail(stores, nowOf(d), booking.clientId))) {
      let url = `${d.origin}/`;
      if (booking.clientId) url = `${d.origin}${linkPath("client", await issueBookingLink(d.catalog, d.tenantId, "client", booking.clientId))}`;
      const data: BookingEmailData = { ...base, otherName: await senderName(d.tenant, d.appName), timeZone: booking.clientTimeZone, url };
      await d.mail.toClient(booking.clientEmail, data, owner?.id ?? null);
    }
    if (opts.owner !== false && owner && (await mayEmail(stores, nowOf(d)))) {
      await d.mail.toOwner(owner.email, { ...base, otherName: booking.clientName, timeZone: null, url: `${d.origin}/dashboard/bookings` }, owner.id);
    }
  } catch (err) {
    await d.report("booking: an email about a booking could not be sent", { booking: booking.id, event, error: String(err) });
  }
}

/** Hold a reminder for a newly confirmed booking, when the client asked for reminders. */
export async function scheduleReminder(d: BookingDeps, booking: Booking): Promise<void> {
  const delayMs = booking.starts - REMINDER_BEFORE_MS - nowOf(d);
  if (delayMs <= 0 || !booking.clientEmail) return;
  // Asked now (only a client who has reminders on gets one) and again when it is due.
  if (!isCapabilityEnabled("comms") || !jobsConfig.enabled || !booking.clientId) return;
  if (!(await readPrefs({ tenant: d.tenant, catalog: d.catalog }, booking.clientId)).remindersEnabled) return;
  const owner = await ownerAccount(d.catalog, d.tenantId);
  try {
    await d.mail.reminder({ tenantId: d.tenantId, bookingId: booking.id, starts: booking.starts, delaySeconds: Math.ceil(delayMs / 1000), ownerId: owner?.id ?? null });
  } catch (err) {
    await d.report("booking: a reminder could not be queued", { booking: booking.id, error: String(err) });
  }
}

/** The reminder job: sends only if the booking is still confirmed at the time it was booked for. */
export const bookingReminderJob = registerJobKind<{ tenantId: string; bookingId: string; starts: number }>({
  kind: "booking.reminder",
  maxRunSeconds: 30,
  concurrency: 5,
  async run({ tenantId, bookingId, starts }) {
    if (!isCapabilityEnabled("booking")) return;
    const tenant = await getDb(tenantId);
    const booking = await getBooking(tenant, bookingId);
    if (!booking || booking.status !== "confirmed" || booking.starts !== starts || !booking.clientEmail) return;
    const stores = { tenant, catalog: catalogDb };
    const hold = await reminderHold(stores, new Date(), booking.clientId);
    if (hold === null) return;
    const appName = await getAppName();
    const origin = canonicalBaseUrl();
    const owner = await ownerAccount(catalogDb, tenantId);
    let url = `${origin}/`;
    if (booking.clientId) url = `${origin}${linkPath("client", await issueBookingLink(catalogDb, tenantId, "client", booking.clientId))}`;
    await queueEmail(
      booking.clientEmail,
      bookingClientTemplate,
      {
        appName,
        otherName: await senderName(tenant, appName),
        service: (await getService(tenant, booking.serviceId))?.name ?? "Your session",
        starts: booking.starts,
        timeZone: booking.clientTimeZone,
        event: "reminder",
        refunded: false,
        url,
      },
      { key: `booking-reminder:${booking.id}:${starts}`, userId: owner?.id ?? null, ...(hold > 0 ? { delaySeconds: hold } : {}) },
    );
  },
});

/** The app's own mail path: the background queue (issue 786). */
export const appBookingMail: BookingMail = {
  toClient: (to, data, ownerId) => queueEmail(to, bookingClientTemplate, data, { userId: ownerId }),
  toOwner: (to, data, ownerId) => queueEmail(to, bookingOwnerTemplate, data, { userId: ownerId }),
  reminder: ({ tenantId, bookingId, starts, delaySeconds, ownerId }) =>
    submitJob(catalogDb, {
      kind: bookingReminderJob.kind,
      payload: { tenantId, bookingId, starts },
      key: `booking-reminder:${bookingId}:${starts}`,
      userId: ownerId,
      delaySeconds,
    }),
};
