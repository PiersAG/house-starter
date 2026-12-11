import "server-only";

// What crosses from the plan card and /reactivate (server) to the pay buttons (browser)
// — issue 794: only each subscribe button's words and the plan it asks for (issue 379,
// lib/pricing/plans.ts). No price id crosses: the checkout route chooses the price.

import { z } from "zod";
import { defineDto } from "@/lib/dto";

const Plan = z.object({
  label: z.string(),
  body: z
    .object({
      tier: z.string().optional(),
      interval: z.enum(["month", "year"]).optional(),
    })
    .nullable(),
});

/** The subscribe buttons, in order. */
export const PlansDto = defineDto({ plans: z.array(Plan) });
