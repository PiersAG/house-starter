import "server-only";

// What crosses from the Messages page (server) to MessagesControls (browser) — issue 794:
// a DTO holding only what the page shows. The client's email address stays on the server
// (the page says only whether there is one); the conversation's own id is sent so the
// owner's buttons can name it. App-business-core issue 402.

import { z } from "zod";
import { defineDto } from "@/lib/dto";

const ThreadRow = z.object({
  id: z.string(),
  client: z.string(),
  hasEmail: z.boolean(),
  unread: z.number(),
  last: z.string(),
  selected: z.boolean(),
});

const MessageRow = z.object({
  id: z.string(),
  mine: z.boolean(),
  body: z.string(),
  when: z.string(),
});

/** The conversations, unread first, and the open one's messages. */
export const MessagesDto = defineDto({
  threads: z.array(ThreadRow),
  open: z.object({ id: z.string(), client: z.string(), unread: z.number(), messages: z.array(MessageRow) }).nullable(),
});

export type ThreadRowData = z.infer<typeof ThreadRow>;
export type MessagesData = z.infer<typeof MessagesDto.schema>;
