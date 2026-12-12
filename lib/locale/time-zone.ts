// Time zones (app-business-core issue 522, step 3; Matt Murphy #122: "store each user's time
// zone and schedule every email, reminder and renewal in it"). The ONE place the app works
// out what the time is somewhere, or when a local time happens: quiet hours
// (lib/comms/notify.ts), the unusual-hour sign-in check (lib/session/risk.ts) and emails held
// for a local time (lib/jobs/email.ts) all use it. Pure: no database, no server-only import,
// only the runtime's own time-zone data (Intl), so it is correct across clock changes.

/** A wall-clock reading in one time zone. `month` is 1–12. */
export interface ZoneParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = FORMATTERS.get(timeZone);
  if (!f) {
    // Throws a RangeError for a zone the runtime does not know.
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    FORMATTERS.set(timeZone, f);
  }
  return f;
}

/** True for an IANA time zone the runtime knows ("Europe/London", "America/New_York"). */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false;
  try {
    formatter(value);
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock reading at `at` in `timeZone`. Throws for an unknown zone. */
export function zoneParts(at: Date | number, timeZone: string): ZoneParts {
  const parts = formatter(timeZone).formatToParts(typeof at === "number" ? new Date(at) : at);
  const n = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? NaN);
  return { year: n("year"), month: n("month"), day: n("day"), hour: n("hour"), minute: n("minute"), second: n("second") };
}

/** The hour (0–23) at `atMs` in `timeZone`, or null when the zone is missing or unknown. */
export function localHour(timeZone: string | null, atMs: number): number | null {
  if (!timeZone || !isTimeZone(timeZone)) return null;
  return zoneParts(atMs, timeZone).hour;
}

/** "HH:MM" as { hour, minute }, or null when it is not a 24-hour clock time. */
export function parseClock(hhmm: unknown): { hour: number; minute: number } | null {
  if (typeof hhmm !== "string") return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  return m ? { hour: Number(m[1]), minute: Number(m[2]) } : null;
}

/** How far `timeZone` is ahead of UTC at `atMs`, in milliseconds. */
function offsetMs(atMs: number, timeZone: string): number {
  const p = zoneParts(atMs, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(atMs / 1000) * 1000;
}

const DAY_MS = 86_400_000;

/**
 * The instant a wall-clock time happens in `timeZone`. A time that happens twice (clocks
 * going back) gives the first; a time that never happens (clocks going forward) gives the
 * instant the clocks reach it, moved on by the gap (01:30 on the night London goes forward
 * is 02:30 BST). Throws for an unknown zone.
 */
export function zonedTimeToUtc(
  local: { year: number; month: number; day: number; hour: number; minute: number },
  timeZone: string,
): Date {
  const wall = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  // A zone changes its offset at most once in a day either side, so the right instant is
  // the wall time less the offset just before it or just after it.
  const before = offsetMs(wall - DAY_MS, timeZone);
  const after = offsetMs(wall + DAY_MS, timeZone);
  const matches = [wall - before, wall - after].filter((t) => {
    const p = zoneParts(t, timeZone);
    return p.year === local.year && p.month === local.month && p.day === local.day && p.hour === local.hour && p.minute === local.minute;
  });
  if (matches.length > 0) return new Date(Math.min(...matches));
  return new Date(wall - before);
}

/**
 * The next time the clock reads `hhmm` in `timeZone`, strictly after `now`: a 09:00 reminder
 * asked for at 08:00 local is today's 09:00, asked for at 09:00 or later it is tomorrow's.
 * Throws for a bad clock time or an unknown zone.
 */
export function nextLocalTime(now: Date, hhmm: string, timeZone: string): Date {
  const clock = parseClock(hhmm);
  if (!clock) throw new Error(`lib/locale/time-zone: ${JSON.stringify(hhmm)} is not a 24-hour time ("09:00").`);
  if (!isTimeZone(timeZone)) throw new Error(`lib/locale/time-zone: ${JSON.stringify(timeZone)} is not a time zone.`);
  const today = zoneParts(now, timeZone);
  for (let add = 0; add <= 2; add += 1) {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day + add));
    const at = zonedTimeToUtc(
      { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), ...clock },
      timeZone,
    );
    if (at.getTime() > now.getTime()) return at;
  }
  /* v8 ignore next -- a clock time always comes round again within two days */
  throw new Error("lib/locale/time-zone: no next local time found.");
}

/** Whole seconds from `now` until the clock next reads `hhmm` in `timeZone` (at least 1). */
export function secondsUntilLocalTime(now: Date, hhmm: string, timeZone: string): number {
  return Math.max(1, Math.ceil((nextLocalTime(now, hhmm, timeZone).getTime() - now.getTime()) / 1000));
}
