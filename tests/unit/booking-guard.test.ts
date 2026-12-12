// @vitest-environment node
//
// The double-booking guard (app-business-core issue 371; booking spec R1, R6, B5; CEO ruling
// 2026-12-10 on issue 747): database triggers refuse an overlapping booking on insert and on
// update, and a class seat past capacity. The concurrent cases open SEPARATE connections to one
// database file through the template's own libSQL client and send their writes at the same
// moment: exactly one gets the slot. The guard lives in the database, not in the capability's
// code, so this file runs (and must pass) with the `booking` switch on and off — the
// capability-matrix job runs it in both legs.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";
import { conflictOf, insertBooking, transition, type NewBooking } from "@/lib/booking/store";

const T0 = Date.parse("2027-03-22T09:00:00Z");
const MIN = 60_000;

function booking(over: Partial<NewBooking> = {}): NewBooking {
  return {
    ownerId: "t_a",
    serviceId: "s1",
    clientId: null,
    clientName: "Sam",
    clientEmail: null,
    clientTimeZone: null,
    starts: T0,
    ends: T0 + 60 * MIN,
    busyFrom: T0,
    busyTo: T0 + 60 * MIN,
    capacity: 1,
    status: "confirmed",
    mode: "self_serve",
    locationType: "fixed",
    locationDetail: null,
    holdUntil: null,
    ...over,
  };
}

let dir: string;
let file: string;
let clients: Client[];

async function open(): Promise<{ client: Client; db: AppDatabase }> {
  const client = createClient({ url: `file:${file}` });
  await client.execute("PRAGMA busy_timeout = 10000;");
  clients.push(client);
  return { client, db: drizzle(client) as AppDatabase };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "booking-guard-"));
  file = join(dir, "tenant.db");
  clients = [];
  const m = createMigrationDatabase(`file:${file}`);
  await runMigrations(m, { role: "tenant" });
  m.close();
});

afterEach(() => {
  for (const c of clients) c.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the double-booking guard (database triggers)", () => {
  it("refuses an overlapping held or confirmed booking of the same owner, on insert", async () => {
    const { db } = await open();
    expect("id" in (await insertBooking(db, booking()))).toBe(true);
    expect(await insertBooking(db, booking({ starts: T0 + 30 * MIN, ends: T0 + 90 * MIN, busyFrom: T0 + 30 * MIN, busyTo: T0 + 90 * MIN, status: "held", holdUntil: T0 }))).toEqual({ conflict: "booking_overlap" });
    // Touching end to start is not an overlap; another owner, a request and a cancelled booking never clash.
    expect("id" in (await insertBooking(db, booking({ starts: T0 + 60 * MIN, ends: T0 + 120 * MIN, busyFrom: T0 + 60 * MIN, busyTo: T0 + 120 * MIN })))).toBe(true);
    expect("id" in (await insertBooking(db, booking({ ownerId: "t_b" })))).toBe(true);
    expect("id" in (await insertBooking(db, booking({ status: "requested" })))).toBe(true);
    expect("id" in (await insertBooking(db, booking({ status: "cancelled" })))).toBe(true);
  });

  it("compares the busy time, so a buffer cannot be booked over", async () => {
    const { db } = await open();
    await insertBooking(db, booking({ busyTo: T0 + 75 * MIN }));
    expect(await insertBooking(db, booking({ starts: T0 + 60 * MIN, ends: T0 + 120 * MIN, busyFrom: T0 + 60 * MIN, busyTo: T0 + 120 * MIN }))).toEqual({ conflict: "booking_overlap" });
  });

  it("refuses an update into an overlap (approving a request, moving a booking) and frees a cancelled slot", async () => {
    const { db } = await open();
    const first = await insertBooking(db, booking());
    const request = await insertBooking(db, booking({ status: "requested" }));
    if (!("id" in first) || !("id" in request)) throw new Error("setup failed");
    expect(await transition(db, request.id, "requested", { status: "held", holdUntil: T0 })).toBe("booking_overlap");
    expect(await transition(db, first.id, "confirmed", { status: "cancelled" })).toBe("changed");
    expect(await transition(db, request.id, "requested", { status: "held", holdUntil: T0 })).toBe("changed");
    // A booking moved onto its own time is not an overlap with itself.
    expect(await transition(db, request.id, "held", { starts: T0 + 5 * MIN, busyFrom: T0 + 5 * MIN })).toBe("changed");
  });

  it("R6: seats of one class share their time, up to the class's capacity", async () => {
    const { db } = await open();
    const seat = booking({ serviceId: "class", capacity: 2 });
    expect("id" in (await insertBooking(db, seat))).toBe(true);
    expect("id" in (await insertBooking(db, seat))).toBe(true);
    expect(await insertBooking(db, seat)).toEqual({ conflict: "booking_full" });
    // A one-to-one session cannot sit on top of the class.
    expect(await insertBooking(db, booking())).toEqual({ conflict: "booking_overlap" });
  });

  it("B5: overlapping bookings sent at the same moment on separate connections — exactly one is stored", async () => {
    const conns = await Promise.all([open(), open(), open(), open(), open()]);
    const results = await Promise.all(
      conns.map(({ db }, i) => insertBooking(db, booking({ clientName: `client ${i}`, starts: T0 + i * MIN, busyFrom: T0 + i * MIN }))),
    );
    expect(results.filter((r) => "id" in r)).toHaveLength(1);
    expect(results.filter((r) => "conflict" in r && r.conflict === "booking_overlap")).toHaveLength(4);
    const stored = await conns[0].client.execute("SELECT count(*) AS n FROM bookings WHERE status IN ('held','confirmed')");
    expect(Number(stored.rows[0].n)).toBe(1);
  });

  it("R6: last-seat bookings sent at the same moment — never more seats than the class has", async () => {
    const conns = await Promise.all([open(), open(), open(), open()]);
    const results = await Promise.all(conns.map(({ db }) => insertBooking(db, booking({ serviceId: "class", capacity: 3 }))));
    expect(results.filter((r) => "id" in r)).toHaveLength(3);
    expect(results.filter((r) => "conflict" in r)).toEqual([{ conflict: "booking_full" }]);
  });

  it("reads the trigger's refusal through the driver's wrapping", () => {
    expect(conflictOf(new Error("outer", { cause: new Error("SQLITE_CONSTRAINT_TRIGGER: booking_overlap") }))).toBe("booking_overlap");
    expect(conflictOf(new Error("something else"))).toBeNull();
  });
});
