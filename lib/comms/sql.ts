// The DDL for messaging (`comms`, app-business-core #402; wiki/specs/comms-capability-spec.md
// in app-business-core), kept beside the code that uses it and appended to the two
// migrations in lib/migrate.ts. Idempotent, like the rest of the migration. Kept in sync
// with lib/comms/schema.ts (messageLinks, messageThreads, messages).
//
// CATALOG (control plane): the hashes of clients' private links — the client is not signed
// in, so this row is how a link finds its workspace (and conversation) before that
// workspace's database is opened.
//
// TENANT (data plane): the conversations and their messages, in the owner's own database.

export const COMMS_CATALOG_SQL = `
CREATE TABLE IF NOT EXISTS message_links (
  token_hash TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  thread_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS message_links_thread_idx ON message_links(tenant_id, thread_id);
`;

export const COMMS_TENANT_SQL = `
CREATE TABLE IF NOT EXISTS message_threads (
  id TEXT PRIMARY KEY NOT NULL,
  client_name TEXT NOT NULL,
  client_email TEXT,
  started_by TEXT NOT NULL,
  owner_unread INTEGER NOT NULL DEFAULT 0,
  client_unread INTEGER NOT NULL DEFAULT 0,
  last_message_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS message_threads_recent_idx ON message_threads(last_message_at);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY NOT NULL,
  thread_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS messages_thread_idx ON messages(thread_id, created_at);
`;
