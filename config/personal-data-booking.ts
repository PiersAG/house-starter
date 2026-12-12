// The personal-data map's entries for booking (app-business-core #371), spread into
// PERSONAL_DATA_MAP through config/personal-data-features.ts and held by the same tests
// (tests/unit/personal-data-map.test.ts): every table and identifying column covered, and the
// legal documents rendered from them.

import type { DataMapEntry } from "@/config/personal-data-types";

const OWN: Pick<DataMapEntry, "plane" | "linkedBy" | "category" | "purpose" | "lawfulBasis" | "processors" | "onErasure"> = {
  plane: "tenant",
  linkedBy: null,
  category: "Your own data",
  purpose: "To let your clients book sessions with you in the app.",
  lawfulBasis: "contract",
  processors: ["vercel", "turso"],
  onErasure: { rule: "tenant_database" },
};

export const BOOKING_DATA_MAP: Record<string, DataMapEntry> = {
  bookingServices: {
    ...OWN,
    personal: ["createdAt"],
    holds: "the services you offer: their names, lengths, prices and places per session",
    retention: "While your account is open.",
    notPersonal: {
      id: "A random id for the service.",
      name: "The service's name, as you wrote it.",
      durationMin: "How long a session lasts.",
      price: "What a session costs.",
      currency: "The currency it is charged in.",
      capacity: "How many people one session takes.",
      active: "Whether it is still offered.",
    },
  },
  bookingRules: {
    ...OWN,
    personal: ["timeZone", "locationDetail", "createdAt"],
    holds: "your weekly availability: days, times, your time zone and where sessions happen",
    retention: "While your account is open, or until you remove the rule.",
    notPersonal: {
      id: "A random id for the rule.",
      weekday: "The day of the week.",
      startMin: "When the window opens.",
      endMin: "When it closes.",
      mode: "Whether clients book straight away or ask first.",
      locationType: "The kind of place (yours, video, the client's).",
      bufferBeforeMin: "The gap kept before a session.",
      bufferAfterMin: "The gap kept after a session.",
      serviceId: "The service the window is kept for, if any.",
    },
  },
  bookingBlocks: {
    ...OWN,
    personal: ["starts", "ends", "note", "createdAt"],
    holds: "the times you have blocked out, with an optional note",
    retention: "While your account is open, or until you remove it.",
    notPersonal: { id: "A random id for the blocked time." },
  },
  bookingClients: {
    ...OWN,
    personal: ["name", "email", "createdAt"],
    holds: "the clients who may book with you: each one's name and email",
    retention: "While your account is open.",
    notPersonal: { id: "A random id for the client." },
  },
  bookings: {
    ...OWN,
    personal: [
      "clientId",
      "clientName",
      "clientEmail",
      "clientTimeZone",
      "starts",
      "ends",
      "busyFrom",
      "busyTo",
      "status",
      "locationDetail",
      "holdUntil",
      "refund",
      "cancelledBy",
      "createdAt",
    ],
    holds: "your clients' bookings: who, when, where (a client's address for a session at their premises), whether paid, cancelled or paid back",
    retention: "While your account is open.",
    notPersonal: {
      id: "A random id for the booking.",
      ownerId: "Your workspace's id: whose calendar it is on.",
      serviceId: "The service booked.",
      capacity: "How many places the session had.",
      mode: "How it was booked.",
      locationType: "The kind of place.",
      paymentRequestId: "The payment record that pays for it.",
    },
  },
  bookingLinks: {
    plane: "catalog",
    personal: ["tenantId", "clientId"],
    linkedBy: "tenantId",
    linkKind: "tenantId",
    category: "Booking service records",
    holds: "a scrambled copy of each private booking link, your calendar feed link and your open booking link",
    purpose: "To open the right booking page when your client follows your link.",
    lawfulBasis: "contract",
    processors: ["vercel", "turso"],
    retention: "While your account is open.",
    onErasure: { rule: "delete" },
    notPersonal: { kind: "Whether the link opens a client's page, your calendar feed or your open booking page." },
  },
};
