// The capabilities' DDL, appended to the two migrations in lib/migrate.ts (the one migration
// path): client payments (app-business-core #401), messaging (#402), the background job queue
// (#786), credit top-ups (#379), booking (#371) and AI usage (#1122). Each capability keeps its DDL beside its own
// code; a new one is added here, so lib/migrate.ts stays under the line limit. Order matters
// only within each half and is the order they were added.

import { PAYMENTS_CATALOG_SQL, PAYMENTS_TENANT_SQL } from "@/lib/payments/sql";
import { COMMS_CATALOG_SQL, COMMS_TENANT_SQL } from "@/lib/comms/sql";
import { JOBS_CATALOG_SQL } from "@/lib/jobs/sql";
import { PRICING_CATALOG_SQL } from "@/lib/pricing/sql";
import { AI_CATALOG_SQL } from "@/lib/ai/sql";
import { BOOKING_CATALOG_SQL, BOOKING_TENANT_SQL } from "@/lib/booking/sql";

export const CAPABILITY_CATALOG_SQL =
  PAYMENTS_CATALOG_SQL + COMMS_CATALOG_SQL + JOBS_CATALOG_SQL + PRICING_CATALOG_SQL + BOOKING_CATALOG_SQL + AI_CATALOG_SQL;

export const CAPABILITY_TENANT_SQL = PAYMENTS_TENANT_SQL + COMMS_TENANT_SQL + BOOKING_TENANT_SQL;
