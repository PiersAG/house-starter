// The capabilities' tables, re-exported by lib/schema.ts (the one schema module everything
// reads): client payments (app-business-core #401) and messaging (#402). A new capability's
// tables are added here, so lib/schema.ts stays under the line limit.

export * from "@/lib/payments/schema";
export * from "@/lib/comms/schema";
