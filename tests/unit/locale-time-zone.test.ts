// Time zones (app-business-core issue 522, step 3): the one helper that works out what the time
// is somewhere and when a local time happens (lib/locale/time-zone.ts), across clock changes.

import { describe, expect, it } from "vitest";
import {
  isTimeZone,
  localHour,
  nextLocalTime,
  parseClock,
  secondsUntilLocalTime,
  zoneParts,
  zonedTimeToUtc,
} from "@/lib/locale/time-zone";

const iso = (d: Date) => d.toISOString();

describe("time zones", () => {
  it("knows a real zone and refuses anything else", () => {
    expect(isTimeZone("Europe/London")).toBe(true);
    expect(isTimeZone("America/New_York")).toBe(true);
    expect(isTimeZone("UTC")).toBe(true);
    for (const bad of ["Mars/Base", "", 42, null, undefined, "x".repeat(65)]) expect(isTimeZone(bad)).toBe(false);
  });

  it("reads the wall clock somewhere", () => {
    expect(zoneParts(Date.parse("2027-01-15T14:05:09Z"), "America/New_York")).toEqual({
      year: 2027, month: 1, day: 15, hour: 9, minute: 5, second: 9,
    });
    expect(zoneParts(new Date("2027-01-15T23:30:00Z"), "Australia/Sydney")).toMatchObject({ day: 16, hour: 10 });
  });

  it("the local hour, or null for a missing or unknown zone", () => {
    expect(localHour("Europe/London", Date.parse("2026-11-02T03:00:00Z"))).toBe(3);
    expect(localHour("Asia/Tokyo", Date.parse("2026-11-02T03:00:00Z"))).toBe(12);
    expect(localHour("Europe/London", Date.parse("2026-11-02T00:30:00Z"))).toBe(0);
    expect(localHour(null, 0)).toBeNull();
    expect(localHour("Not/AZone", 0)).toBeNull();
  });

  it("reads a 24-hour clock time", () => {
    expect(parseClock("09:00")).toEqual({ hour: 9, minute: 0 });
    expect(parseClock("23:59")).toEqual({ hour: 23, minute: 59 });
    for (const bad of ["9:00", "24:00", "12:60", "", null, 900]) expect(parseClock(bad)).toBeNull();
  });
});

describe("when a local time happens", () => {
  it("an ordinary day", () => {
    expect(iso(zonedTimeToUtc({ year: 2027, month: 1, day: 15, hour: 9, minute: 0 }, "America/New_York"))).toBe("2027-01-15T14:00:00.000Z");
    expect(iso(zonedTimeToUtc({ year: 2027, month: 7, day: 15, hour: 9, minute: 0 }, "America/New_York"))).toBe("2027-07-15T13:00:00.000Z");
    expect(iso(zonedTimeToUtc({ year: 2027, month: 7, day: 15, hour: 9, minute: 0 }, "Europe/London"))).toBe("2027-07-15T08:00:00.000Z");
  });

  it("a time that never happens (clocks forward) moves on by the gap", () => {
    // London goes forward at 01:00 GMT on 28 March 2027: 01:30 does not exist; it is 02:30 BST.
    expect(iso(zonedTimeToUtc({ year: 2027, month: 3, day: 28, hour: 1, minute: 30 }, "Europe/London"))).toBe("2027-03-28T01:30:00.000Z");
    // New York goes forward at 02:00 EST on 14 March 2027: 02:30 is 03:30 EDT.
    expect(iso(zonedTimeToUtc({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 }, "America/New_York"))).toBe("2027-03-14T07:30:00.000Z");
  });

  it("a time that happens twice (clocks back) is the first", () => {
    // London goes back at 02:00 BST on 31 October 2027: 01:30 BST comes first.
    expect(iso(zonedTimeToUtc({ year: 2027, month: 10, day: 31, hour: 1, minute: 30 }, "Europe/London"))).toBe("2027-10-31T00:30:00.000Z");
  });
});

describe("the next 09:00 where the person is", () => {
  it("today's when it is still to come, tomorrow's when it has passed or is now", () => {
    expect(iso(nextLocalTime(new Date("2027-01-15T13:00:00Z"), "09:00", "America/New_York"))).toBe("2027-01-15T14:00:00.000Z");
    expect(iso(nextLocalTime(new Date("2027-01-15T14:00:00Z"), "09:00", "America/New_York"))).toBe("2027-01-16T14:00:00.000Z");
    expect(iso(nextLocalTime(new Date("2027-01-15T15:00:00Z"), "09:00", "America/New_York"))).toBe("2027-01-16T14:00:00.000Z");
  });

  it("across a clock change: the same 09:00 on the person's clock, a different hour in UTC", () => {
    // Saturday 13 March, 10:00 EST: Sunday's 09:00 is already summer time (EDT, UTC-4).
    expect(iso(nextLocalTime(new Date("2027-03-13T15:00:00Z"), "09:00", "America/New_York"))).toBe("2027-03-14T13:00:00.000Z");
    // Saturday 30 October 2027 in London, 10:00 BST: Sunday's 09:00 is GMT again.
    expect(iso(nextLocalTime(new Date("2027-10-30T09:00:00Z"), "09:00", "Europe/London"))).toBe("2027-10-31T09:00:00.000Z");
  });

  it("past midnight UTC, on the far side of the world", () => {
    // 20:00 UTC on 15 January is 07:00 on 16 January in Sydney (AEDT, UTC+11).
    expect(iso(nextLocalTime(new Date("2027-01-15T20:00:00Z"), "09:00", "Australia/Sydney"))).toBe("2027-01-15T22:00:00.000Z");
  });

  it("the month and year roll over", () => {
    expect(iso(nextLocalTime(new Date("2027-12-31T20:00:00Z"), "09:00", "Europe/London"))).toBe("2028-01-01T09:00:00.000Z");
  });

  it("refuses a bad clock time or an unknown zone", () => {
    expect(() => nextLocalTime(new Date(), "9am", "Europe/London")).toThrow(/24-hour/);
    expect(() => nextLocalTime(new Date(), "09:00", "Mars/Base")).toThrow(/not a time zone/);
  });

  it("whole seconds until then, at least one", () => {
    expect(secondsUntilLocalTime(new Date("2027-01-15T13:00:00Z"), "09:00", "America/New_York")).toBe(3600);
    expect(secondsUntilLocalTime(new Date("2027-01-15T13:59:59.500Z"), "09:00", "America/New_York")).toBe(1);
  });
});
