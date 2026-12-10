// The tables of messaging (`comms`, app-business-core #402), re-exported by lib/schema.ts,
// which stays the one schema module everything reads. Pure table definitions, like
// lib/schema.ts. DDL: lib/comms/sql.ts.

import "server-only";

import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * CATALOG. A client's private link (comms spec M2): only a HASH of the link's token is
 * stored, so a database read never yields a working link. `kind` is "thread" (one
 * conversation; `threadId` set) or "contact" (the workspace's contact link, through which a
 * client starts a conversation; `threadId` null). Written only by lib/comms/links.ts.
 */
export const messageLinks = sqliteTable("message_links", {
  tokenHash: text("token_hash").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  kind: text("kind").notNull(),
  threadId: text("thread_id"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

/**
 * TENANT PLANE. One conversation between the owner and one client. The client has no
 * account: their name and optional email are the owner's record of them. The two unread
 * counts drive the owner's Messages page and the client's page. Written only by
 * lib/comms/threads.ts.
 */
export const messageThreads = sqliteTable("message_threads", {
  id: text("id").primaryKey(),
  clientName: text("client_name").notNull(),
  clientEmail: text("client_email"),
  /** "owner" or "client" — who wrote first. */
  startedBy: text("started_by").notNull(),
  ownerUnread: integer("owner_unread").notNull().default(0),
  clientUnread: integer("client_unread").notNull().default(0),
  lastMessageAt: integer("last_message_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export type MessageThread = typeof messageThreads.$inferSelect;

/** TENANT PLANE. One message in a conversation. Text only. Written only by lib/comms/threads.ts. */
export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(),
  threadId: text("thread_id").notNull(),
  /** "owner" or "client". */
  sender: text("sender").notNull(),
  body: text("body").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export type Message = typeof messages.$inferSelect;
