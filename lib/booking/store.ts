// Booking's rows in the owner's own database (app-business-core issue 371). The only writer of
// booking_services, booking_rules, booking_blocks, booking_clients and bookings. Every change of
// a booking's status is a guarded update (`WHERE status = <the status it is leaving>`), so two
// requests racing on one booking change it once; the database's triggers (lib/booking/sql.ts)
// refuse any change that would double-book.

import "server-only";

import { and, asc, desc, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import {
  bookingBlocks,
  bookingClients,
  bookingRules,
  bookingServices,
  bookings,
  type Booking,
  type BookingBlock,
  type BookingClient,
  type BookingRule,
  type BookingService,
  type BookingStatus,
  type RefundState,
} from "@/lib/schema";
import type { AppDatabase } from "@/lib/users";
import type { Occupying } from "@/lib/booking/slots";

/** The two refusals the double-booking triggers raise (lib/booking/sql.ts). */
export type Conflict = "booking_overlap" | "booking_full";

/** The trigger's refusal inside whatever the database driver wraps it in, or null. */
export function conflictOf(err: unknown): Conflict | null {
  for (let e: unknown = err, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth += 1) {
    const message = e instanceof Error ? e.message : String(e);
    if (message.includes("booking_overlap")) return "booking_overlap";
    if (message.includes("booking_full")) return "booking_full";
  }
  return null;
}

// ── Services, rules, blocks, clients ─────────────────────────────────────────

export async function addService(
  db: AppDatabase,
  v: { name: string; durationMin: number; price: number; currency: string; capacity: number },
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(bookingServices).values({ id, ...v }).run();
  return id;
}

export async function setServiceActive(db: AppDatabase, id: string, active: boolean): Promise<boolean> {
  const res = await db.update(bookingServices).set({ active }).where(eq(bookingServices.id, id)).run();
  return res.rowsAffected > 0;
}

export async function getService(db: AppDatabase, id: string): Promise<BookingService | null> {
  const rows = await db.select().from(bookingServices).where(eq(bookingServices.id, id)).limit(1).all();
  return rows[0] ?? null;
}

export async function listServices(db: AppDatabase, activeOnly = false): Promise<BookingService[]> {
  const q = db.select().from(bookingServices);
  return (activeOnly ? q.where(eq(bookingServices.active, true)) : q).orderBy(asc(bookingServices.name)).all();
}

export async function addRule(db: AppDatabase, v: Omit<BookingRule, "id" | "createdAt">): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(bookingRules).values({ id, ...v }).run();
  return id;
}

export async function removeRule(db: AppDatabase, id: string): Promise<boolean> {
  return (await db.delete(bookingRules).where(eq(bookingRules.id, id)).run()).rowsAffected > 0;
}

export async function listRules(db: AppDatabase): Promise<BookingRule[]> {
  return db.select().from(bookingRules).orderBy(asc(bookingRules.weekday), asc(bookingRules.startMin)).all();
}

export async function addBlock(db: AppDatabase, v: { starts: number; ends: number; note: string | null }): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(bookingBlocks).values({ id, ...v }).run();
  return id;
}

export async function removeBlock(db: AppDatabase, id: string): Promise<boolean> {
  return (await db.delete(bookingBlocks).where(eq(bookingBlocks.id, id)).run()).rowsAffected > 0;
}

/** Blocked-out times ending after `from` (all of them when no `from`). */
export async function listBlocks(db: AppDatabase, from = 0): Promise<BookingBlock[]> {
  return db.select().from(bookingBlocks).where(gt(bookingBlocks.ends, from)).orderBy(asc(bookingBlocks.starts)).all();
}

export async function addClient(db: AppDatabase, v: { name: string; email: string | null }): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(bookingClients).values({ id, ...v }).run();
  return id;
}

export async function getClient(db: AppDatabase, id: string): Promise<BookingClient | null> {
  const rows = await db.select().from(bookingClients).where(eq(bookingClients.id, id)).limit(1).all();
  return rows[0] ?? null;
}

export async function listClients(db: AppDatabase): Promise<BookingClient[]> {
  return db.select().from(bookingClients).orderBy(asc(bookingClients.name)).all();
}

// ── Bookings ─────────────────────────────────────────────────────────────────

export type NewBooking = Omit<Booking, "id" | "createdAt" | "updatedAt" | "refund" | "cancelledBy" | "paymentRequestId">;

/** Insert a booking; the triggers' refusal comes back as a Conflict, never stored. */
export async function insertBooking(db: AppDatabase, v: NewBooking): Promise<{ id: string } | { conflict: Conflict }> {
  const id = crypto.randomUUID();
  try {
    await db.insert(bookings).values({ id, ...v }).run();
    return { id };
  } catch (err) {
    const conflict = conflictOf(err);
    if (conflict) return { conflict };
    throw err;
  }
}

export async function getBooking(db: AppDatabase, id: string): Promise<Booking | null> {
  const rows = await db.select().from(bookings).where(eq(bookings.id, id)).limit(1).all();
  return rows[0] ?? null;
}

/**
 * Move a booking from `from` to a new status (and any fields with it). Returns "changed",
 * "stale" when it was no longer in `from` (another request got there first), or the
 * triggers' Conflict when the change would double-book.
 */
/** The states a booking can be cancelled from. */
export const CANCELLABLE: BookingStatus[] = ["requested", "held", "confirmed"];
/**
 * A cancel works out its refund from the booking as read and is made only from that same state;
 * when the booking changed in between (a payment landing: held → confirmed) it is read again,
 * up to this many times.
 */
export const CANCEL_TRIES = 3;

export async function transition(
  db: AppDatabase,
  id: string,
  from: BookingStatus | BookingStatus[],
  set: Partial<Pick<Booking, "status" | "holdUntil" | "paymentRequestId" | "refund" | "cancelledBy" | "starts" | "ends" | "busyFrom" | "busyTo" | "locationDetail">>,
): Promise<"changed" | "stale" | Conflict> {
  const froms = Array.isArray(from) ? from : [from];
  try {
    const res = await db
      .update(bookings)
      .set({ ...set, updatedAt: sql`(unixepoch())` })
      .where(and(eq(bookings.id, id), inArray(bookings.status, froms)))
      .run();
    return res.rowsAffected > 0 ? "changed" : "stale";
  } catch (err) {
    const conflict = conflictOf(err);
    if (conflict) return conflict;
    throw err;
  }
}

/** Mark a refund's progress (due → refunded), guarded like a status change. */
export async function setRefund(db: AppDatabase, id: string, from: RefundState, to: RefundState): Promise<boolean> {
  const res = await db
    .update(bookings)
    .set({ refund: to, updatedAt: sql`(unixepoch())` })
    .where(and(eq(bookings.id, id), eq(bookings.refund, from)))
    .run();
  return res.rowsAffected > 0;
}

/**
 * Release every hold whose time has run out (B4, C3: silently), so the slot is free again.
 * Run before every booking read and write: a lapsed hold never stands in anyone's way, with
 * no scheduled sweep needed (Vercel's free plan runs a schedule once a day).
 */
export async function releaseLapsedHolds(db: AppDatabase, now: number): Promise<number> {
  const res = await db
    .update(bookings)
    .set({ status: "expired", updatedAt: sql`(unixepoch())` })
    .where(and(eq(bookings.status, "held"), lte(bookings.holdUntil, now)))
    .run();
  return res.rowsAffected;
}

/** Bookings that occupy time ending after `from` (held or confirmed). */
export async function occupying(db: AppDatabase, ownerId: string, from: number): Promise<Occupying[]> {
  return db
    .select({ serviceId: bookings.serviceId, starts: bookings.starts, ends: bookings.ends, busyFrom: bookings.busyFrom, busyTo: bookings.busyTo })
    .from(bookings)
    .where(and(eq(bookings.ownerId, ownerId), inArray(bookings.status, ["held", "confirmed"]), gt(bookings.busyTo, from)))
    .all();
}

export async function listBookings(db: AppDatabase, opts: { clientId?: string; since?: number } = {}): Promise<Booking[]> {
  const conds = [];
  if (opts.clientId) conds.push(eq(bookings.clientId, opts.clientId));
  if (opts.since !== undefined) conds.push(or(gt(bookings.ends, opts.since), eq(bookings.status, "requested")));
  const q = db.select().from(bookings);
  return (conds.length ? q.where(and(...conds)) : q).orderBy(desc(bookings.starts)).all();
}

/** The booking a payment request pays for. */
export async function bookingForPayment(db: AppDatabase, paymentRequestId: string): Promise<Booking | null> {
  const rows = await db.select().from(bookings).where(eq(bookings.paymentRequestId, paymentRequestId)).limit(1).all();
  return rows[0] ?? null;
}

/** How many bookings a client has waiting (held or requested): the per-client limit counts these. */
export async function pendingForClient(db: AppDatabase, clientId: string): Promise<number> {
  const rows = await db
    .select({ n: sql<number>`count(*)` })
    .from(bookings)
    .where(and(eq(bookings.clientId, clientId), inArray(bookings.status, ["held", "requested"])))
    .all();
  return Number(rows[0]?.n ?? 0);
}

/** Every confirmed seat of one class session (D4). */
export async function sessionSeats(db: AppDatabase, serviceId: string, starts: number): Promise<Booking[]> {
  return db
    .select()
    .from(bookings)
    .where(and(eq(bookings.serviceId, serviceId), eq(bookings.starts, starts), inArray(bookings.status, ["held", "confirmed"])))
    .all();
}
