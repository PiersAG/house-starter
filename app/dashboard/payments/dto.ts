import "server-only";

// What crosses from the payments page (server) to PaymentsControls (browser) — issue
// 794: a DTO holding only what the board shows. Stripe's ids, the payout account's id
// and every other server-side field stay on the server; the request's own id is sent so
// the owner's "make payment link" button can name it.

import { z } from "zod";
import { defineDto } from "@/lib/dto";

const BoardRow = z.object({
  id: z.string(),
  client: z.string(),
  description: z.string(),
  amount: z.string(),
  repeats: z.enum(["week", "month"]).nullable(),
  age: z.number(),
  band: z.enum(["green", "amber", "red", "paid"]),
  bandLabel: z.string(),
  bandStyle: z.string(),
  fee: z.string().nullable(),
  net: z.string().nullable(),
  linkable: z.boolean(),
});

/** The payments-due board: its rows, most urgent first. */
export const BoardDto = defineDto({ rows: z.array(BoardRow) });

export type BoardRowData = z.infer<typeof BoardRow>;
