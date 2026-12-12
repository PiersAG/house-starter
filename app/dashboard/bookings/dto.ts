import "server-only";

// What crosses from the Bookings page (server) to BookingsControls (browser) — issue 794: a DTO
// holding only what the page shows, already written in the owner's own region and time zone.
// Clients' email addresses stay on the server (the page says only whether there is one).
// App-business-core issue 371.

import { z } from "zod";
import { defineDto } from "@/lib/dto";

const Service = z.object({ id: z.string(), name: z.string(), length: z.string(), price: z.string(), capacity: z.number(), active: z.boolean() });
const Rule = z.object({ id: z.string(), day: z.string(), window: z.string(), mode: z.string(), where: z.string(), service: z.string() });
const Block = z.object({ id: z.string(), when: z.string(), note: z.string() });
const Client = z.object({ id: z.string(), name: z.string(), hasEmail: z.boolean() });
const BookingRow = z.object({
  id: z.string(),
  client: z.string(),
  service: z.string(),
  when: z.string(),
  where: z.string(),
  status: z.string(),
  refund: z.string(),
  isClass: z.boolean(),
  actions: z.array(z.enum(["approve", "decline", "cancel", "cancel_session", "refund"])),
});

/** Everything the owner's Bookings page lists. */
export const BookingsDto = defineDto({
  services: z.array(Service),
  rules: z.array(Rule),
  blocks: z.array(Block),
  clients: z.array(Client),
  bookings: z.array(BookingRow),
});

export type BookingsData = z.infer<typeof BookingsDto.schema>;
export type BookingRowData = z.infer<typeof BookingRow>;
