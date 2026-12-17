// The personal-data map's entries kept beside it so config/personal-data.ts stays under the
// line limit: client payments (app-business-core #401), messaging (#402) and the background
// job queue (#786) and credit top-ups (#379). Spread into PERSONAL_DATA_MAP and held by the same tests.

import type { DataMapEntry } from "@/config/personal-data-types";
import { PAYMENTS_DATA_MAP } from "@/config/personal-data-payments";
import { COMMS_DATA_MAP } from "@/config/personal-data-comms";
import { BOOKING_DATA_MAP } from "@/config/personal-data-booking";
import { JOBS_DATA_MAP } from "@/config/personal-data-jobs";
import { AI_DATA_MAP } from "@/config/personal-data-ai";
import { PRICING_DATA_MAP } from "@/config/personal-data-pricing";

export const FEATURE_DATA_MAP: Record<string, DataMapEntry> = { ...PAYMENTS_DATA_MAP, ...COMMS_DATA_MAP, ...BOOKING_DATA_MAP, ...JOBS_DATA_MAP, ...PRICING_DATA_MAP, ...AI_DATA_MAP };
