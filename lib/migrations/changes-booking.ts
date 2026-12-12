// The schema changes of booking (app-business-core issue 371), spread into SCHEMA_CHANGES
// (lib/migrations/changes.ts) and held by the same tests (tests/unit/migration-changes.test.ts).
// Same rules as every entry there.

import type { SchemaChange } from "@/lib/migrations/changes";

export const BOOKING_SCHEMA_CHANGES: SchemaChange[] = [
  {
    id: "0014-booking-catalog",
    date: "2026-12-12",
    plane: "catalog",
    kind: "expand",
    summary:
      "Booking (issue 371): the hashes of clients' private booking links, the owner's calendar feed link and the open booking page's link (lib/booking/links.ts).",
    adds: [
      "booking_links", "booking_links.client_id", "booking_links.created_at", "booking_links.kind",
      "booking_links.tenant_id", "booking_links.token_hash", "index:booking_links_tenant_idx",
    ],
    reverse: "DROP INDEX IF EXISTS booking_links_tenant_idx;\nDROP TABLE IF EXISTS booking_links;",
  },
  {
    id: "0015-booking-tenant",
    date: "2026-12-12",
    plane: "tenant",
    kind: "expand",
    summary:
      "Booking (issue 371): the owner's services, weekly availability, blocked-out times, booking clients and bookings, in the owner's own database, with the two triggers that refuse a double booking (lib/booking/sql.ts).",
    adds: [
      "booking_blocks", "booking_blocks.created_at", "booking_blocks.ends", "booking_blocks.id",
      "booking_blocks.note", "booking_blocks.starts", "booking_clients",
      "booking_clients.created_at", "booking_clients.email", "booking_clients.id",
      "booking_clients.name", "booking_rules", "booking_rules.buffer_after_min",
      "booking_rules.buffer_before_min", "booking_rules.created_at", "booking_rules.end_min",
      "booking_rules.id", "booking_rules.location_detail", "booking_rules.location_type",
      "booking_rules.mode", "booking_rules.service_id", "booking_rules.start_min",
      "booking_rules.time_zone", "booking_rules.weekday", "booking_services",
      "booking_services.active", "booking_services.capacity", "booking_services.created_at",
      "booking_services.currency", "booking_services.duration_min", "booking_services.id",
      "booking_services.name", "booking_services.price", "bookings", "bookings.busy_from",
      "bookings.busy_to", "bookings.cancelled_by", "bookings.capacity", "bookings.client_email",
      "bookings.client_id", "bookings.client_name", "bookings.client_time_zone",
      "bookings.created_at", "bookings.ends", "bookings.hold_until", "bookings.id",
      "bookings.location_detail", "bookings.location_type", "bookings.mode", "bookings.owner_id",
      "bookings.payment_request_id", "bookings.refund", "bookings.service_id", "bookings.starts",
      "bookings.status", "bookings.updated_at", "index:bookings_client_idx",
      "index:bookings_owner_time_idx", "index:bookings_status_idx",
    ],
    reverse: "DROP TRIGGER IF EXISTS bookings_no_overlap_insert;\nDROP TRIGGER IF EXISTS bookings_no_overlap_update;\nDROP INDEX IF EXISTS bookings_client_idx;\nDROP INDEX IF EXISTS bookings_owner_time_idx;\nDROP INDEX IF EXISTS bookings_status_idx;\nDROP TABLE IF EXISTS booking_blocks;\nDROP TABLE IF EXISTS booking_clients;\nDROP TABLE IF EXISTS booking_rules;\nDROP TABLE IF EXISTS booking_services;\nDROP TABLE IF EXISTS bookings;",
  },
];
