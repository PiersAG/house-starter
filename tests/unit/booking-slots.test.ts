// Slot generation (app-business-core issue 371; booking spec R4, R5, B1, B6, acceptance 7): a
// pure function of the rules, blocked-out times, bookings that occupy time, the service and the
// range. Rules keep their local time across a clock change; a mixed week (straight-away booking
// on some days, ask-first on others) shows each day's own behaviour across the change weekend.

import { describe, expect, it } from "vitest";
import { generateSlots, type SlotQuery, type SlotRule } from "@/lib/booking/slots";

const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const at = (s: string) => Date.parse(s);

function rule(over: Partial<SlotRule>): SlotRule {
  return {
    id: "r1",
    weekday: 1,
    startMin: 9 * 60,
    endMin: 12 * 60,
    timeZone: "Europe/London",
    mode: "self_serve",
    locationType: "fixed",
    locationDetail: null,
    bufferBeforeMin: 0,
    bufferAfterMin: 0,
    serviceId: null,
    ...over,
  };
}

function query(over: Partial<SlotQuery>): SlotQuery {
  return {
    rules: [rule({})],
    blocks: [],
    occupying: [],
    service: { id: "s1", durationMin: 60, capacity: 1 },
    from: at("2027-03-15T00:00:00Z"),
    to: at("2027-04-05T00:00:00Z"),
    now: at("2027-03-01T00:00:00Z"),
    minNoticeHours: 0,
    maxAdvanceDays: 365,
    ...over,
  };
}

describe("booking slots", () => {
  it("keeps a Monday 09:00 rule at 09:00 on the owner's clock across the clock change", () => {
    const starts = generateSlots(query({})).map((s) => iso(s.starts));
    // Before the change London is on UTC; after it, an hour ahead.
    expect(starts.filter((s) => s.startsWith("2027-03-22"))).toEqual(["2027-03-22T09:00:00.000Z", "2027-03-22T10:00:00.000Z", "2027-03-22T11:00:00.000Z"]);
    expect(starts.filter((s) => s.startsWith("2027-03-29"))).toEqual(["2027-03-29T08:00:00.000Z", "2027-03-29T09:00:00.000Z", "2027-03-29T10:00:00.000Z"]);
  });

  it("acceptance 7: a mixed week shows each day's own mode across the change weekend", () => {
    const slots = generateSlots(
      query({
        rules: [
          rule({ id: "sat", weekday: 6, startMin: 600, endMin: 720, mode: "request_only", locationType: "client_premises" }),
          rule({ id: "sun", weekday: 7, startMin: 600, endMin: 720, mode: "self_serve" }),
        ],
        from: at("2027-03-27T00:00:00Z"),
        to: at("2027-03-29T00:00:00Z"),
      }),
    );
    expect(slots.map((s) => [iso(s.starts), s.mode, s.locationType])).toEqual([
      ["2027-03-27T10:00:00.000Z", "request_only", "client_premises"],
      ["2027-03-27T11:00:00.000Z", "request_only", "client_premises"],
      // Sunday 28 March: clocks went forward at 01:00, so 10:00 BST is 09:00 UTC.
      ["2027-03-28T09:00:00.000Z", "self_serve", "fixed"],
      ["2027-03-28T10:00:00.000Z", "self_serve", "fixed"],
    ]);
  });

  it("leaves room for buffers and steps by the session plus its buffers", () => {
    const slots = generateSlots(query({ rules: [rule({ bufferBeforeMin: 15, bufferAfterMin: 15 })], from: at("2027-03-22T00:00:00Z"), to: at("2027-03-23T00:00:00Z") }));
    expect(slots.map((s) => [iso(s.starts), iso(s.busyFrom), iso(s.busyTo)])).toEqual([
      ["2027-03-22T09:15:00.000Z", "2027-03-22T09:00:00.000Z", "2027-03-22T10:30:00.000Z"],
      ["2027-03-22T10:45:00.000Z", "2027-03-22T10:30:00.000Z", "2027-03-22T12:00:00.000Z"],
    ]);
  });

  it("leaves out blocked-out times and times another booking (or its buffer) occupies", () => {
    const day = { from: at("2027-03-22T00:00:00Z"), to: at("2027-03-23T00:00:00Z") };
    const slots = generateSlots(
      query({
        ...day,
        blocks: [{ starts: at("2027-03-22T09:30:00Z"), ends: at("2027-03-22T09:45:00Z") }],
        occupying: [{ serviceId: "other", starts: at("2027-03-22T11:00:00Z"), ends: at("2027-03-22T11:30:00Z"), busyFrom: at("2027-03-22T11:00:00Z"), busyTo: at("2027-03-22T11:30:00Z") }],
      }),
    );
    expect(slots.map((s) => iso(s.starts))).toEqual(["2027-03-22T10:00:00.000Z"]);
  });

  it("applies the minimum notice and the maximum advance", () => {
    const slots = generateSlots(query({ now: at("2027-03-22T08:30:00Z"), minNoticeHours: 2, maxAdvanceDays: 1 }));
    expect(slots.map((s) => iso(s.starts))).toEqual(["2027-03-22T11:00:00.000Z"]);
  });

  it("B6: a class session is offered while places are left, with the count", () => {
    const service = { id: "class", durationMin: 60, capacity: 3 };
    const seat = { serviceId: "class", starts: at("2027-03-22T09:00:00Z"), ends: at("2027-03-22T10:00:00Z"), busyFrom: at("2027-03-22T09:00:00Z"), busyTo: at("2027-03-22T10:00:00Z") };
    const day = { from: at("2027-03-22T00:00:00Z"), to: at("2027-03-23T00:00:00Z"), service };
    expect(generateSlots(query({ ...day, occupying: [seat, seat] }))[0].seatsLeft).toBe(1);
    expect(generateSlots(query({ ...day, occupying: [seat, seat, seat] })).map((s) => iso(s.starts))[0]).toBe("2027-03-22T10:00:00.000Z");
  });

  it("a rule kept for one service offers nothing for another", () => {
    expect(generateSlots(query({ rules: [rule({ serviceId: "only-this" })] }))).toEqual([]);
  });

  it("a rule ending at midnight (24:00) fills the evening", () => {
    const slots = generateSlots(query({ rules: [rule({ startMin: 22 * 60, endMin: 1440 })], from: at("2027-03-22T00:00:00Z"), to: at("2027-03-23T00:00:00Z") }));
    expect(slots.map((s) => iso(s.starts))).toEqual(["2027-03-22T22:00:00.000Z", "2027-03-22T23:00:00.000Z"]);
    expect(slots[1].ends - slots[1].starts).toBe(H);
  });
});
