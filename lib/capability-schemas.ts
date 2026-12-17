// The capabilities' tables, re-exported by lib/schema.ts (the one schema module everything
// reads): client payments (app-business-core #401), messaging (#402), booking (#371) and the background job
// queue (#786, a per-app switch rather than a capability). A new capability's tables are
// added here, so lib/schema.ts stays under the line limit.

export * from "@/lib/payments/schema";
export * from "@/lib/comms/schema";
export * from "@/lib/jobs/schema";
export * from "@/lib/pricing/schema";
export * from "@/lib/booking/schema";
export * from "@/lib/ai/schema";
