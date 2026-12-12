// The DDL for booking (app-business-core issue 371; booking spec R1, R2, R4–R6), kept beside the
// code that uses it and appended to the two migrations in lib/migrate.ts. Idempotent, like the
// rest of the migration. Kept in sync with lib/booking/schema.ts.
//
// CATALOG (control plane): the private links — a client's booking link, the owner's calendar
// feed and the open booking page — because a link names neither the workspace nor the client,
// and the app must find whose workspace it is before it opens that workspace's database.
//
// TENANT (data plane): the owner's services, weekly rules, blocked-out times, clients and the
// bookings themselves, in the owner's own database (spec P6: data stays home).
//
// THE DOUBLE-BOOKING GUARD (R1; CEO ruling 2026-12-10 on issue 747): two triggers refuse a
// booking that would overlap another booking of the same owner that still occupies its time
// (held or confirmed), on insert and on update. The time compared is the booking's busy time
// (its start and end with the rule's buffers around them), so a buffer can never be booked
// over either. libSQL lets one writer change a database at a time, so two people booking one
// slot at the same moment cannot both get it: one commits, the other gets `booking_overlap`,
// which the app shows as "slot just taken" (B5). No application locking.
//
// Seats of one class (R6): bookings of the same class service at exactly the same time share
// that time — they are one session — and the trigger counts them instead: a seat past the
// class's capacity is refused with `booking_full`. The count runs inside the same single
// writer, so two last-seat bookings at the same moment cannot both get in.

export const BOOKING_CATALOG_SQL = `
CREATE TABLE IF NOT EXISTS booking_links (
  token_hash TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  client_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS booking_links_tenant_idx ON booking_links(tenant_id, kind, client_id);
`;

export const BOOKING_TENANT_SQL = `
CREATE TABLE IF NOT EXISTS booking_services (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  duration_min INTEGER NOT NULL,
  price INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS booking_rules (
  id TEXT PRIMARY KEY NOT NULL,
  weekday INTEGER NOT NULL,
  start_min INTEGER NOT NULL,
  end_min INTEGER NOT NULL,
  time_zone TEXT NOT NULL,
  mode TEXT NOT NULL,
  location_type TEXT NOT NULL,
  location_detail TEXT,
  buffer_before_min INTEGER NOT NULL DEFAULT 0,
  buffer_after_min INTEGER NOT NULL DEFAULT 0,
  service_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS booking_blocks (
  id TEXT PRIMARY KEY NOT NULL,
  starts INTEGER NOT NULL,
  ends INTEGER NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS booking_clients (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  email TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  client_id TEXT,
  client_name TEXT NOT NULL,
  client_email TEXT,
  client_time_zone TEXT,
  starts INTEGER NOT NULL,
  ends INTEGER NOT NULL,
  busy_from INTEGER NOT NULL,
  busy_to INTEGER NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  mode TEXT NOT NULL,
  location_type TEXT NOT NULL,
  location_detail TEXT,
  hold_until INTEGER,
  payment_request_id TEXT,
  refund TEXT NOT NULL DEFAULT 'none',
  cancelled_by TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS bookings_owner_time_idx ON bookings(owner_id, busy_from, busy_to);
CREATE INDEX IF NOT EXISTS bookings_status_idx ON bookings(status, starts);
CREATE INDEX IF NOT EXISTS bookings_client_idx ON bookings(client_id, status);

CREATE TRIGGER IF NOT EXISTS bookings_no_overlap_insert BEFORE INSERT ON bookings
WHEN NEW.status IN ('held', 'confirmed')
BEGIN
  SELECT RAISE(ABORT, 'booking_overlap') WHERE EXISTS (
    SELECT 1 FROM bookings b
    WHERE b.owner_id = NEW.owner_id AND b.status IN ('held', 'confirmed')
      AND b.busy_from < NEW.busy_to AND NEW.busy_from < b.busy_to
      AND NOT (NEW.capacity > 1 AND b.service_id = NEW.service_id AND b.starts = NEW.starts AND b.ends = NEW.ends)
  );
  SELECT RAISE(ABORT, 'booking_full') WHERE NEW.capacity <= (
    SELECT count(*) FROM bookings b
    WHERE b.owner_id = NEW.owner_id AND b.status IN ('held', 'confirmed')
      AND b.service_id = NEW.service_id AND b.starts = NEW.starts AND b.ends = NEW.ends
  );
END;

CREATE TRIGGER IF NOT EXISTS bookings_no_overlap_update BEFORE UPDATE ON bookings
WHEN NEW.status IN ('held', 'confirmed')
BEGIN
  SELECT RAISE(ABORT, 'booking_overlap') WHERE EXISTS (
    SELECT 1 FROM bookings b
    WHERE b.id <> NEW.id AND b.owner_id = NEW.owner_id AND b.status IN ('held', 'confirmed')
      AND b.busy_from < NEW.busy_to AND NEW.busy_from < b.busy_to
      AND NOT (NEW.capacity > 1 AND b.service_id = NEW.service_id AND b.starts = NEW.starts AND b.ends = NEW.ends)
  );
  SELECT RAISE(ABORT, 'booking_full') WHERE NEW.capacity <= (
    SELECT count(*) FROM bookings b
    WHERE b.id <> NEW.id AND b.owner_id = NEW.owner_id AND b.status IN ('held', 'confirmed')
      AND b.service_id = NEW.service_id AND b.starts = NEW.starts AND b.ends = NEW.ends
  );
END;
`;
