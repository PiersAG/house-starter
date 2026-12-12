// The tables of booking (app-business-core issue 371; booking spec R1–R6), re-exported by
// lib/capability-schemas.ts and so by lib/schema.ts, the one schema module everything reads.
// Pure table definitions. DDL (with the double-booking triggers): lib/booking/sql.ts.
//
// Every time is stored in UTC as whole milliseconds (R5: one form throughout). A weekly rule
// is stored in the owner's own time zone (`timeZone`, an IANA name) as minutes past midnight,
// so slots keep their local time across a clock change.

import "server-only";

import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * CATALOG. A private booking link: only a HASH of its token is stored, so a database read
 * never yields a working link. `kind` is "client" (one client's booking page; `clientId`
 * names them), "calendar" (the owner's read-only calendar feed, A4) or "public" (the open
 * booking page, which works only while the owner has opened booking to everyone, policy 1).
 * Written only by lib/booking/links.ts.
 */
export const bookingLinks = sqliteTable("booking_links", {
  tokenHash: text("token_hash").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  kind: text("kind", { enum: ["client", "calendar", "public"] }).notNull(),
  clientId: text("client_id"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

/** TENANT. What can be booked (A1): a capacity over 1 is a class. Price in the smallest unit. */
export const bookingServices = sqliteTable("booking_services", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  durationMin: integer("duration_min").notNull(),
  price: integer("price").notNull().default(0),
  currency: text("currency").notNull(),
  capacity: integer("capacity").notNull().default(1),
  /** Switched off services take no new bookings; their bookings are kept. */
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export type BookingService = typeof bookingServices.$inferSelect;

/** TENANT. One weekly availability rule (A2). `weekday` 1 = Monday … 7 = Sunday. */
export const bookingRules = sqliteTable("booking_rules", {
  id: text("id").primaryKey(),
  weekday: integer("weekday").notNull(),
  startMin: integer("start_min").notNull(),
  endMin: integer("end_min").notNull(),
  timeZone: text("time_zone").notNull(),
  mode: text("mode", { enum: ["self_serve", "request_only"] }).notNull(),
  locationType: text("location_type", { enum: ["fixed", "video", "client_premises"] }).notNull(),
  locationDetail: text("location_detail"),
  bufferBeforeMin: integer("buffer_before_min").notNull().default(0),
  bufferAfterMin: integer("buffer_after_min").notNull().default(0),
  /** Only this service may be booked in the rule's window; null: any service. */
  serviceId: text("service_id"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export type BookingRule = typeof bookingRules.$inferSelect;

/** TENANT. A one-off time the owner is not available (A5), UTC milliseconds. */
export const bookingBlocks = sqliteTable("booking_blocks", {
  id: text("id").primaryKey(),
  starts: integer("starts").notNull(),
  ends: integer("ends").notNull(),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export type BookingBlock = typeof bookingBlocks.$inferSelect;

/** TENANT. A client who may book (policy 1: gated to clients the owner adds). */
export const bookingClients = sqliteTable("booking_clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export type BookingClient = typeof bookingClients.$inferSelect;

export type BookingStatus = "requested" | "held" | "confirmed" | "expired" | "declined" | "cancelled";
/** none: nothing paid back; due: a refund is owed and not yet made; refunded; not_due: inside the cutoff. */
export type RefundState = "none" | "due" | "refunded" | "not_due";

/**
 * TENANT. A booking (R2's state machine: requested → held → confirmed; held → expired;
 * requested → declined; confirmed → cancelled). `starts`/`ends` are the session;
 * `busyFrom`/`busyTo` add the rule's buffers and are what the double-booking triggers compare.
 * `capacity` is copied from the service when booked, so the triggers need no join.
 */
export const bookings = sqliteTable("bookings", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  serviceId: text("service_id").notNull(),
  clientId: text("client_id"),
  clientName: text("client_name").notNull(),
  clientEmail: text("client_email"),
  /** The client's time zone when they booked (from their connection), for their emails. */
  clientTimeZone: text("client_time_zone"),
  starts: integer("starts").notNull(),
  ends: integer("ends").notNull(),
  busyFrom: integer("busy_from").notNull(),
  busyTo: integer("busy_to").notNull(),
  capacity: integer("capacity").notNull().default(1),
  status: text("status", { enum: ["requested", "held", "confirmed", "expired", "declined", "cancelled"] }).notNull(),
  mode: text("mode", { enum: ["self_serve", "request_only", "manual"] }).notNull(),
  locationType: text("location_type", { enum: ["fixed", "video", "client_premises"] }).notNull(),
  locationDetail: text("location_detail"),
  /** While held: when the slot is released if unpaid (UTC milliseconds). */
  holdUntil: integer("hold_until"),
  /** The payment request (lib/payments) that pays for it: booking writes its payments there (D5). */
  paymentRequestId: text("payment_request_id"),
  refund: text("refund", { enum: ["none", "due", "refunded", "not_due"] }).notNull().default("none"),
  cancelledBy: text("cancelled_by", { enum: ["client", "owner", "system"] }),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export type Booking = typeof bookings.$inferSelect;
