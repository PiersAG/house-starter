// Booking emails (app-business-core issue 371; booking spec policy 6: confirmations and
// cancellations to both parties; C2: an approved request's payment link; R3: a late payment
// paid back). Like messaging's notices they carry only the app's name, the service, the time
// and one link the server builds; built with the `html` tag (./html.ts), so every value is
// escaped as text and the only link goes through `safeUrl` (http(s) only).
//
// The time is written in the recipient's own time zone: the client's from their connection
// when they booked (`timeZone`), else the reader's (lib/locale/format.ts, issue 522).

import type { EmailTemplate } from "@/lib/email/send";
import { html, safeUrl } from "@/lib/email/templates/html";
import { renderLayout } from "@/lib/email/templates/layout";
import { formatDateTime, DEFAULT_LOCALE_CONTEXT, type LocaleContext } from "@/lib/locale/format";

export type BookingEvent =
  | "confirmed"
  | "requested"
  | "approved"
  | "declined"
  | "cancelled"
  | "rescheduled"
  | "slot_taken"
  | "reminder";

export interface BookingEmailData {
  appName: string;
  /** The business (to a client) or the client's name (to the owner). */
  otherName: string;
  service: string;
  /** The session's start, UTC milliseconds. */
  starts: number;
  /** The time zone to write the time in, or null for the reader's own. */
  timeZone: string | null;
  event: BookingEvent;
  /** Set when a payment was, or will be, paid back. */
  refunded: boolean;
  /** The recipient's booking page (client) or Bookings page (owner). */
  url: string;
}

const HEADLINE: Record<BookingEvent, (d: BookingEmailData) => string> = {
  confirmed: (d) => `Booking confirmed: ${d.service}`,
  requested: (d) => `New booking request: ${d.service}`,
  approved: (d) => `Request approved — pay to confirm: ${d.service}`,
  declined: (d) => `Booking request declined: ${d.service}`,
  cancelled: (d) => `Booking cancelled: ${d.service}`,
  rescheduled: (d) => `Booking moved: ${d.service}`,
  slot_taken: (d) => `Slot taken — your payment is being returned: ${d.service}`,
  reminder: (d) => `Reminder: ${d.service}`,
};

function lines(d: BookingEmailData, when: string, toClient: boolean): string[] {
  const out = [`${d.service} with ${d.otherName}, ${when}.`];
  if (d.event === "approved") out.push("The time is held for you until the payment is made. Open your booking page to pay.");
  if (d.event === "slot_taken") out.push("Your payment arrived after the time was taken by someone else, so it has not been booked.");
  if (d.event === "requested" && !toClient) out.push("Approve or decline it on your Bookings page.");
  if (d.refunded) out.push("The payment is paid back to the card or account it came from; banks usually take 5–10 days.");
  return out;
}

function para(line: string) {
  return html`<p style="margin:0 0 16px;font-size:15px;line-height:1.6">${line}</p>`;
}

function render(d: BookingEmailData, reader: LocaleContext | undefined, toClient: boolean) {
  const ctx = { locale: (reader ?? DEFAULT_LOCALE_CONTEXT).locale, timeZone: d.timeZone ?? (reader ?? DEFAULT_LOCALE_CONTEXT).timeZone };
  const when = `${formatDateTime(d.starts, ctx)} (${ctx.timeZone})`;
  const subject = HEADLINE[d.event](d);
  const body = lines(d, when, toClient);
  const label = toClient ? "Open your booking page" : "Open Bookings";
  const bodyHtml = html`
      <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">${subject}</h1>
      ${body.map(para)}
      <p style="margin:0 0 24px"><a href="${safeUrl(d.url)}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-size:15px">${label}</a></p>
      <p style="margin:0;font-size:13px;line-height:1.6;color:#52525b">Sent by ${d.appName}.</p>`;
  const text = [subject, "", ...body, "", `${label}: ${safeUrl(d.url)}`, "", `Sent by ${d.appName}.`].join("\n");
  return { subject, html: renderLayout({ title: subject, bodyHtml, previewText: subject }), text };
}

/** To a client: their booking changed (or a reminder they asked for). */
export const bookingClientTemplate: EmailTemplate<BookingEmailData> = {
  name: "booking-client",
  render: (d, reader) => render(d, reader, true),
};

/** To the owner: a booking was made, requested or cancelled. */
export const bookingOwnerTemplate: EmailTemplate<BookingEmailData> = {
  name: "booking-owner",
  render: (d, reader) => render(d, reader, false),
};
