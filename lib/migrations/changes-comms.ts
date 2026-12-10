// The schema changes of messaging (`comms`, app-business-core issue 402), spread into
// SCHEMA_CHANGES (lib/migrations/changes.ts) and held by the same tests
// (tests/unit/migration-changes.test.ts). Same rules as every entry there.

import type { SchemaChange } from "@/lib/migrations/changes";

export const COMMS_SCHEMA_CHANGES: SchemaChange[] = [
  {
    id: "0008-comms-catalog",
    date: "2026-12-10",
    plane: "catalog",
    kind: "expand",
    summary:
      "Messaging (issue 402): the hashes of clients' private links to their conversations and of each workspace's contact link (lib/comms/links.ts).",
    adds: [
      "index:message_links_thread_idx", "message_links", "message_links.created_at",
      "message_links.kind", "message_links.tenant_id", "message_links.thread_id",
      "message_links.token_hash",
    ],
    reverse: "DROP INDEX IF EXISTS message_links_thread_idx;\nDROP TABLE IF EXISTS message_links;",
  },
  {
    id: "0009-comms-threads",
    date: "2026-12-10",
    plane: "tenant",
    kind: "expand",
    summary:
      "Messaging (issue 402): the owner's conversations with clients and their messages, in the owner's own database (lib/comms/threads.ts).",
    adds: [
      "index:message_threads_recent_idx", "index:messages_thread_idx", "message_threads",
      "message_threads.client_email", "message_threads.client_name", "message_threads.client_unread",
      "message_threads.created_at", "message_threads.id", "message_threads.last_message_at",
      "message_threads.owner_unread", "message_threads.started_by", "message_threads.updated_at",
      "messages", "messages.body", "messages.created_at", "messages.id", "messages.sender",
      "messages.thread_id",
    ],
    reverse:
      "DROP INDEX IF EXISTS message_threads_recent_idx;\nDROP INDEX IF EXISTS messages_thread_idx;\nDROP TABLE IF EXISTS message_threads;\nDROP TABLE IF EXISTS messages;",
  },
];
