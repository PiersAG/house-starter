// Conversations and messages in the owner's own database (app-business-core #402). The
// only writer of message_threads and messages.

import "server-only";

import { asc, desc, eq, sql } from "drizzle-orm";
import { messages, messageThreads, type Message, type MessageThread } from "@/lib/schema";
import type { AppDatabase } from "@/lib/users";

export type Sender = "owner" | "client";

export async function createThread(
  db: AppDatabase,
  input: { clientName: string; clientEmail: string | null; startedBy: Sender },
): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .insert(messageThreads)
    .values({ id, clientName: input.clientName, clientEmail: input.clientEmail, startedBy: input.startedBy })
    .run();
  return id;
}

export async function getThread(db: AppDatabase, id: string): Promise<MessageThread | null> {
  const rows = await db.select().from(messageThreads).where(eq(messageThreads.id, id)).limit(1).all();
  return rows[0] ?? null;
}

/** Every conversation, unread ones first, then the most recent. */
export async function listThreads(db: AppDatabase): Promise<MessageThread[]> {
  return db
    .select()
    .from(messageThreads)
    .orderBy(desc(sql`${messageThreads.ownerUnread} > 0`), desc(messageThreads.lastMessageAt), desc(messageThreads.createdAt))
    .all();
}

export async function listMessages(db: AppDatabase, threadId: string): Promise<Message[]> {
  return db
    .select()
    .from(messages)
    .where(eq(messages.threadId, threadId))
    // Same-second messages keep the order they were written in (SQLite's rowid).
    .orderBy(asc(messages.createdAt), asc(sql`rowid`))
    .all();
}

/** Add a message; the other side's unread count goes up by one. */
export async function addMessage(db: AppDatabase, threadId: string, sender: Sender, body: string): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(messages).values({ id, threadId, sender, body }).run();
  const bump =
    sender === "owner"
      ? { clientUnread: sql`${messageThreads.clientUnread} + 1` }
      : { ownerUnread: sql`${messageThreads.ownerUnread} + 1` };
  await db
    .update(messageThreads)
    .set({ ...bump, lastMessageAt: sql`(unixepoch())`, updatedAt: sql`(unixepoch())` })
    .where(eq(messageThreads.id, threadId))
    .run();
  return id;
}

/** One side has read the conversation. */
export async function markRead(db: AppDatabase, threadId: string, reader: Sender): Promise<void> {
  await db
    .update(messageThreads)
    .set(reader === "owner" ? { ownerUnread: 0 } : { clientUnread: 0 })
    .where(eq(messageThreads.id, threadId))
    .run();
}

/** Remove a conversation and its messages. */
export async function deleteThread(db: AppDatabase, threadId: string): Promise<void> {
  await db.delete(messages).where(eq(messages.threadId, threadId)).run();
  await db.delete(messageThreads).where(eq(messageThreads.id, threadId)).run();
}
