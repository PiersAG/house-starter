// Checking what the owner and a client type (app-business-core issue 371). Every refusal is
// one plain sentence. Names keep to the same character rule as messaging's (lib/comms/input.ts),
// because a client's name goes into the owner's emails.

import "server-only";

import { BookingRefusal } from "@/lib/booking/types";
import { optionalEmail, requireName } from "@/lib/comms/input";
import { parseAmount } from "@/lib/payments/money";
import { isTimeZone, zonedTimeToUtc } from "@/lib/locale/time-zone";
import type { LocationType, RuleMode } from "@/lib/booking/slots";

const UUID = /^[0-9a-f-]{36}$/;

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 && t.length <= max ? t : null;
}

function int(v: unknown, min: number, max: number, message: string): number {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,6}$/.test(v.trim()) ? Number(v.trim()) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) throw new BookingRefusal(message, 400);
  return n;
}

/** A client's name and optional email, refused in one plain sentence. Reuses messaging's rule. */
export function clientInput(name: unknown, email: unknown): { name: string; email: string | null } {
  try {
    return { name: requireName(name), email: optionalEmail(email) };
  } catch (err) {
    throw new BookingRefusal(err instanceof Error ? err.message : "Check the name and email.", 400);
  }
}

export function idInput(v: unknown, what: string): string {
  if (typeof v !== "string" || !UUID.test(v)) throw new BookingRefusal(`Choose ${what}.`, 400);
  return v;
}

export function serviceInput(v: { name: unknown; duration: unknown; price: unknown; capacity: unknown }): {
  name: string;
  durationMin: number;
  price: number;
  capacity: number;
} {
  const name = text(v.name, 80);
  if (!name) throw new BookingRefusal("Give the service a name (up to 80 characters).", 400);
  const durationMin = int(v.duration, 5, 720, "Enter a length between 5 and 720 minutes.");
  let price = 0;
  if (v.price != null && v.price !== "" && v.price !== "0" && v.price !== "0.00") {
    const p = typeof v.price === "string" ? parseAmount(v.price) : null;
    if (p === null) throw new BookingRefusal("Enter a price between 1.00 and 10,000.00, or leave it empty for a free service.", 400);
    price = p;
  }
  const capacity = v.capacity == null || v.capacity === "" ? 1 : int(v.capacity, 1, 200, "Enter how many people can book one session: 1 to 200.");
  return { name, durationMin, price, capacity };
}

const MODES: RuleMode[] = ["self_serve", "request_only"];
const LOCATIONS: LocationType[] = ["fixed", "video", "client_premises"];

/** "HH:MM" as minutes past midnight; "24:00" allowed for an end. */
function clock(v: unknown, end: boolean): number {
  const m = typeof v === "string" ? /^([01]\d|2[0-4]):([0-5]\d)$/.exec(v) : null;
  const mins = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  if (!m || mins > 1440 || (!end && mins === 1440)) throw new BookingRefusal("Enter times as HH:MM, for example 09:00.", 400);
  return mins;
}

export function ruleInput(
  v: { weekday: unknown; start: unknown; end: unknown; mode: unknown; locationType: unknown; locationDetail: unknown; bufferBefore: unknown; bufferAfter: unknown; serviceId: unknown },
  defaults: { before: number; after: number },
  timeZone: string,
) {
  const weekday = int(v.weekday, 1, 7, "Choose a day of the week.");
  const startMin = clock(v.start, false);
  const endMin = clock(v.end, true);
  if (endMin <= startMin) throw new BookingRefusal("The end time must be after the start time.", 400);
  if (!MODES.includes(v.mode as RuleMode)) throw new BookingRefusal("Choose whether clients book straight away or ask first.", 400);
  if (!LOCATIONS.includes(v.locationType as LocationType)) throw new BookingRefusal("Choose where sessions happen.", 400);
  const locationDetail = v.locationDetail == null || v.locationDetail === "" ? null : text(v.locationDetail, 200);
  if (v.locationDetail && !locationDetail) throw new BookingRefusal("Keep the place under 200 characters.", 400);
  const buffer = (b: unknown, d: number) => (b == null || b === "" ? d : int(b, 0, 240, "Enter a gap between 0 and 240 minutes."));
  const serviceId = v.serviceId == null || v.serviceId === "" ? null : idInput(v.serviceId, "a service");
  if (!isTimeZone(timeZone)) throw new Error("lib/booking/input.ts: the owner's time zone is not one the runtime knows.");
  return {
    weekday,
    startMin,
    endMin,
    timeZone,
    mode: v.mode as RuleMode,
    locationType: v.locationType as LocationType,
    locationDetail,
    bufferBeforeMin: buffer(v.bufferBefore, defaults.before),
    bufferAfterMin: buffer(v.bufferAfter, defaults.after),
    serviceId,
  };
}

/** A local date and time ("2027-03-01", "09:30") on `timeZone`'s clock, as UTC milliseconds. */
export function localInstant(date: unknown, time: unknown, timeZone: string, what: string): number {
  const d = typeof date === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  const t = typeof time === "string" ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time) : null;
  if (!d || !t) throw new BookingRefusal(`Enter the ${what} as a date and a time.`, 400);
  return zonedTimeToUtc(
    { year: Number(d[1]), month: Number(d[2]), day: Number(d[3]), hour: Number(t[1]), minute: Number(t[2]) },
    timeZone,
  ).getTime();
}

export function blockInput(v: { startDate: unknown; startTime: unknown; endDate: unknown; endTime: unknown; note: unknown }, timeZone: string) {
  const starts = localInstant(v.startDate, v.startTime, timeZone, "start");
  const ends = localInstant(v.endDate, v.endTime, timeZone, "end");
  if (ends <= starts) throw new BookingRefusal("The end must be after the start.", 400);
  const note = v.note == null || v.note === "" ? null : text(v.note, 120);
  if (v.note && !note) throw new BookingRefusal("Keep the note under 120 characters.", 400);
  return { starts, ends, note };
}

/** A slot a client picked: its start in UTC milliseconds, as the page sent it. */
export function slotInput(v: unknown): number {
  const n = typeof v === "string" && /^\d{12,14}$/.test(v) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n)) throw new BookingRefusal("Choose a time from the list.", 400);
  return n;
}

/** Where a session at the client's premises happens (C1). */
export function addressInput(v: unknown): string {
  const a = text(v, 200);
  if (!a) throw new BookingRefusal("Enter the address where the session happens (up to 200 characters).", 400);
  return a;
}
