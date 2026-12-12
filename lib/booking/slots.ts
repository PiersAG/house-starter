// Slot generation (app-business-core issue 371; booking spec R4, R5, B1, B6): a PURE function
// of the owner's weekly rules, blocked-out times, the bookings that occupy time, the service
// and the date range — computed on every read, never stored as rows.
//
// Rules are in the owner's own time zone (each rule carries its IANA zone), so a 09:00–17:00
// Monday rule is 09:00–17:00 on the owner's clock in winter and in summer: each day's window
// is turned into UTC with lib/locale/time-zone.ts (the app's one time-zone helper, issue 522),
// which handles the clock change. Everything returned is UTC milliseconds; pages show it in
// the reader's own time zone.
//
// No server-only import and no database: the same function runs in the tests.

import { zoneParts, zonedTimeToUtc } from "@/lib/locale/time-zone";

const MINUTE = 60_000;
const DAY = 86_400_000;

export type RuleMode = "self_serve" | "request_only";
export type LocationType = "fixed" | "video" | "client_premises";

export interface SlotRule {
  id: string;
  /** 1 = Monday … 7 = Sunday, on the rule's own clock. */
  weekday: number;
  /** Minutes past midnight on the rule's clock; endMin may be 1440 (midnight at the end). */
  startMin: number;
  endMin: number;
  timeZone: string;
  mode: RuleMode;
  locationType: LocationType;
  locationDetail: string | null;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  serviceId: string | null;
}

export interface SlotService {
  id: string;
  durationMin: number;
  capacity: number;
}

/** A booking that occupies time (held and not lapsed, or confirmed). */
export interface Occupying {
  serviceId: string;
  starts: number;
  ends: number;
  busyFrom: number;
  busyTo: number;
}

export interface Slot {
  starts: number;
  ends: number;
  busyFrom: number;
  busyTo: number;
  ruleId: string;
  mode: RuleMode;
  locationType: LocationType;
  locationDetail: string | null;
  /** For a class: the seats still free; 1 for a one-to-one service. */
  seatsLeft: number;
}

export interface SlotQuery {
  rules: SlotRule[];
  blocks: { starts: number; ends: number }[];
  occupying: Occupying[];
  service: SlotService;
  /** The range to list, UTC milliseconds: slots starting at or after `from` and before `to`. */
  from: number;
  to: number;
  now: number;
  minNoticeHours: number;
  maxAdvanceDays: number;
}

const overlaps = (aFrom: number, aTo: number, bFrom: number, bTo: number) => aFrom < bTo && bFrom < aTo;

/** ISO weekday (1 = Monday) of a calendar date. */
function isoWeekday(year: number, month: number, day: number): number {
  const d = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return d === 0 ? 7 : d;
}

/** The instant `minutes` past midnight of a calendar date happens on `timeZone`'s clock. */
function at(year: number, month: number, day: number, minutes: number, timeZone: string): number {
  const extraDays = Math.floor(minutes / 1440);
  const rest = minutes - extraDays * 1440;
  const d = new Date(Date.UTC(year, month - 1, day + extraDays));
  return zonedTimeToUtc(
    { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: Math.floor(rest / 60), minute: rest % 60 },
    timeZone,
  ).getTime();
}

/** One rule's windows (UTC) that can hold a slot in [from, to). */
function windows(rule: SlotRule, from: number, to: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const first = zoneParts(from - DAY, rule.timeZone);
  for (let k = 0; ; k += 1) {
    const d = new Date(Date.UTC(first.year, first.month - 1, first.day + k));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const start = at(y, m, day, rule.startMin, rule.timeZone);
    if (start >= to) break;
    if (isoWeekday(y, m, day) !== rule.weekday) continue;
    const end = at(y, m, day, rule.endMin, rule.timeZone);
    if (end > from) out.push({ start, end });
  }
  return out;
}

/**
 * Every bookable slot of `service` in [from, to): inside a rule's window (with its buffers),
 * at least the minimum notice from now and within the maximum advance, clear of every
 * blocked-out time and of every booking that occupies time. A class slot already holding
 * seats of the same session is offered while seats are left. Sorted by start; one slot per
 * start time (the first matching rule's).
 */
export function generateSlots(q: SlotQuery): Slot[] {
  const dur = q.service.durationMin * MINUTE;
  if (!(dur > 0) || q.to <= q.from) return [];
  const earliest = q.now + q.minNoticeHours * 3_600_000;
  const latest = q.now + q.maxAdvanceDays * DAY;
  const byStart = new Map<number, Slot>();
  for (const rule of q.rules) {
    if (rule.serviceId !== null && rule.serviceId !== q.service.id) continue;
    const before = rule.bufferBeforeMin * MINUTE;
    const after = rule.bufferAfterMin * MINUTE;
    const step = dur + before + after;
    for (const w of windows(rule, q.from, q.to)) {
      for (let s = w.start + before; s + dur + after <= w.end; s += step) {
        if (s < q.from || s >= q.to || s < earliest || s > latest || byStart.has(s)) continue;
        const slot: Slot = {
          starts: s,
          ends: s + dur,
          busyFrom: s - before,
          busyTo: s + dur + after,
          ruleId: rule.id,
          mode: rule.mode,
          locationType: rule.locationType,
          locationDetail: rule.locationDetail,
          seatsLeft: q.service.capacity,
        };
        if (q.blocks.some((b) => overlaps(slot.busyFrom, slot.busyTo, b.starts, b.ends))) continue;
        let free = true;
        let taken = 0;
        for (const o of q.occupying) {
          if (!overlaps(slot.busyFrom, slot.busyTo, o.busyFrom, o.busyTo)) continue;
          const sameSession = q.service.capacity > 1 && o.serviceId === q.service.id && o.starts === slot.starts && o.ends === slot.ends;
          if (sameSession) taken += 1;
          else free = false;
        }
        if (!free || taken >= q.service.capacity) continue;
        slot.seatsLeft = q.service.capacity - taken;
        byStart.set(s, slot);
      }
    }
  }
  return [...byStart.values()].sort((a, b) => a.starts - b.starts);
}
