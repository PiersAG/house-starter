// The page a client sees at their private booking link (app-business-core issue 371; booking spec
// B1–B6, C1, C3, D2, D3). Plain HTML with no script, like messaging's client page, whose page
// shell it uses (lib/comms/client-page.ts): it needs no session, no cookie and no nonce, and
// every value is inert text through the escaping `html` tag. Each action is a small form that
// posts back to the same address (same origin only); times are written in the client's own
// time zone (their connection's, issue 522).

import "server-only";

import { PLAIN } from "@/lib/plain-page-colours";
import { html, type SafeHtml } from "@/lib/email/templates/html";
import { formatDate, formatMoney, formatTime, type LocaleContext } from "@/lib/locale/format";
import type { ClientView } from "@/lib/booking/client";
import type { Slot } from "@/lib/booking/slots";

const BUTTON = `padding:.4rem .8rem;font:inherit;background:${PLAIN.ink};color:${PLAIN.paper};border:0;border-radius:.375rem`;
const QUIET = `padding:.4rem .8rem;font:inherit;background:${PLAIN.paper};color:${PLAIN.ink};border:1px solid ${PLAIN.border};border-radius:.375rem`;
const FIELD = `display:block;width:100%;box-sizing:border-box;margin-top:.25rem;padding:.5rem;font:inherit;border:1px solid ${PLAIN.border};border-radius:.375rem`;

const STATUS: Record<string, string> = {
  requested: "Waiting for approval",
  held: "Held — waiting for payment",
  confirmed: "Confirmed",
  expired: "Released (not paid in time)",
  declined: "Declined",
  cancelled: "Cancelled",
};

const WHERE: Record<string, string> = { fixed: "At the business", video: "By video", client_premises: "At your address" };

function hidden(name: string, value: string): SafeHtml {
  return html`<input type="hidden" name="${name}" value="${value}">`;
}

function slotList(v: { slots: Slot[]; action: string; serviceId: string; reader: LocaleContext; moving: string | null }): SafeHtml {
  if (v.slots.length === 0) return html`<p>No free times in these seven days.</p>`;
  const byDay = new Map<string, Slot[]>();
  for (const s of v.slots) {
    const day = formatDate(s.starts, v.reader);
    byDay.set(day, [...(byDay.get(day) ?? []), s]);
  }
  return html`${[...byDay.entries()].map(
    ([day, slots]) => html`<h3 style="font-size:1rem;margin:1rem 0 .25rem">${day}</h3>
<ul style="list-style:none;padding:0;margin:0">${slots.map(
      (s) => html`<li style="margin:.25rem 0"><form method="post" action="${v.action}" style="display:flex;flex-wrap:wrap;gap:.5rem;align-items:end">
${hidden("action", v.moving ? "move" : "book")}${hidden("service", v.serviceId)}${hidden("starts", String(s.starts))}${v.moving ? hidden("booking", v.moving) : null}
<span>${formatTime(s.starts, v.reader)}–${formatTime(s.ends, v.reader)} · ${WHERE[s.locationType] ?? ""}${s.locationDetail && s.locationType !== "client_premises" ? html` (${s.locationDetail})` : null}${s.seatsLeft > 1 ? html` · ${String(s.seatsLeft)} places left` : null}${s.mode === "request_only" ? html` · by request` : null}</span>
${s.locationType === "client_premises" && !v.moving ? html`<label>Your address <input name="address" required maxlength="200" style="${FIELD}"></label>` : null}
<button type="submit" style="${BUTTON}">${v.moving ? "Move here" : s.mode === "request_only" ? "Request" : "Book"}</button></form></li>`,
    )}</ul>`,
  )}`;
}

export function clientBody(v: {
  view: ClientView;
  clientName: string;
  fromName: string;
  action: string;
  reader: LocaleContext;
  from: number;
  moving: string | null;
  error: string | null;
  message: string | null;
}): SafeHtml {
  const { view } = v;
  const services = view.services.map(
    (s) => html`<li><a href="${v.action}?service=${s.id}">${s.name}</a> · ${String(s.durationMin)} minutes · ${s.price > 0 ? formatMoney(s.price, s.currency, v.reader) : "free"}${s.capacity > 1 ? html` · class of ${String(s.capacity)}` : null}</li>`,
  );
  const week = 7 * 86_400_000;
  const nav = view.service
    ? html`<p><a href="${v.action}?service=${view.service.id}&from=${String(Math.max(0, v.from - week))}${v.moving ? html`&move=${v.moving}` : null}">Earlier</a> · <a href="${v.action}?service=${view.service.id}&from=${String(v.from + week)}${v.moving ? html`&move=${v.moving}` : null}">Later</a></p>`
    : null;
  const mine = view.bookings.map(
    (b) => html`<li style="margin:0 0 .75rem;padding:.75rem;border:1px solid ${PLAIN.hairline};border-radius:.5rem">
<p style="margin:0"><strong>${b.serviceName}</strong> · ${formatDate(b.starts, v.reader)}, ${formatTime(b.starts, v.reader)}</p>
<p style="margin:.25rem 0">${STATUS[b.status] ?? b.status}${b.refund === "refunded" ? " · paid back" : b.refund === "due" ? " · refund on its way" : null}</p>
<div style="display:flex;flex-wrap:wrap;gap:.5rem">
${b.canPay ? html`<form method="post" action="${v.action}">${hidden("action", "pay")}${hidden("booking", b.id)}<button type="submit" style="${BUTTON}">Pay to confirm</button></form>` : null}
${b.canReschedule ? html`<a href="${v.action}?service=${b.serviceId}&move=${b.id}" style="${QUIET};text-decoration:none">Move</a>` : null}
${b.canCancel ? html`<form method="post" action="${v.action}">${hidden("action", "cancel")}${hidden("booking", b.id)}<button type="submit" style="${QUIET}">Cancel${b.status === "confirmed" && b.paymentRequestId ? (b.refundIfCancelled ? " (full refund)" : " (no refund)") : ""}</button></form>` : null}
</div></li>`,
  );
  return html`<p>Hello ${v.clientName}. Book a session with ${v.fromName}. Keep this link private: anyone who has it can book and cancel as you.</p>
${v.error ? html`<p role="alert" style="color:${PLAIN.error};font-weight:600">${v.error}</p>` : null}${v.message ? html`<p role="status">${v.message}</p>` : null}
<h2 style="font-size:1.1rem">Your bookings</h2>
${mine.length ? html`<ul style="list-style:none;padding:0">${mine}</ul>` : html`<p>None yet.</p>`}
<p style="font-size:.9rem;color:${PLAIN.muted}">Cancel more than ${String(view.policy.cancellationCutoffHours)} hours before for a full refund; after that there is no refund.</p>
<h2 style="font-size:1.1rem">${v.moving ? "Choose a new time" : "Book"}</h2>
${services.length ? html`<ul>${services}</ul>` : html`<p>There is nothing to book right now.</p>`}
${view.service ? html`<h2 style="font-size:1.1rem">${view.service.name}</h2>${nav}${slotList({ slots: view.slots, action: v.action, serviceId: view.service.id, reader: v.reader, moving: v.moving })}` : null}`;
}

export function publicBody(v: { fromName: string; action: string; error: string | null }): SafeHtml {
  return html`<p>Book a session with ${v.fromName}. You will be given your own private booking link.</p>
${v.error ? html`<p role="alert" style="color:${PLAIN.error};font-weight:600">${v.error}</p>` : null}
<form method="post" action="${v.action}">
<p><label for="name">Your name</label><input id="name" name="name" required maxlength="80" style="${FIELD}"></p>
<p><label for="email">Your email (for your confirmation)</label><input id="email" name="email" type="email" maxlength="254" style="${FIELD}"></p>
<button type="submit" style="${BUTTON}">Continue</button>
</form>`;
}
