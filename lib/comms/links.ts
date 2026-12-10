// Clients' private links for messaging (app-business-core #402; comms spec M2). A link is
// /api/messages/c/<token>: 32 random bytes the client never has to sign in with. Only the
// token's SHA-256 is stored (message_links), so a database read gives nobody a working
// link, and the client route finds the workspace and the conversation from that row — the
// caller names neither. Same shape as client payments' links (lib/payments/links.ts).

import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { messageLinks } from "@/lib/schema";
import type { AppDatabase } from "@/lib/users";

const TOKEN_BYTES = 32;
/** base64url of 32 bytes: 43 characters of [A-Za-z0-9_-]. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export type LinkKind = "thread" | "contact";

export interface ResolvedLink {
  tenantId: string;
  kind: LinkKind;
  threadId: string | null;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function linkPath(token: string): string {
  return `/api/messages/c/${token}`;
}

/** A new link (the raw token is returned once and never stored). */
export async function issueLink(
  catalog: AppDatabase,
  tenantId: string,
  kind: LinkKind,
  threadId: string | null,
): Promise<string> {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  await catalog.insert(messageLinks).values({ tokenHash: hashToken(token), tenantId, kind, threadId }).run();
  return token;
}

/** What a token opens, or null for a token that is malformed or unknown. */
export async function resolveLink(catalog: AppDatabase, token: string): Promise<ResolvedLink | null> {
  if (!TOKEN_SHAPE.test(token)) return null;
  const rows = await catalog
    .select({ tenantId: messageLinks.tenantId, kind: messageLinks.kind, threadId: messageLinks.threadId })
    .from(messageLinks)
    .where(eq(messageLinks.tokenHash, hashToken(token)))
    .limit(1)
    .all();
  const row = rows[0];
  if (!row || (row.kind !== "thread" && row.kind !== "contact")) return null;
  return { tenantId: row.tenantId, kind: row.kind, threadId: row.threadId };
}

/** Every link to one conversation stops working (the conversation was deleted). */
export async function removeThreadLinks(catalog: AppDatabase, tenantId: string, threadId: string): Promise<void> {
  await catalog
    .delete(messageLinks)
    .where(and(eq(messageLinks.tenantId, tenantId), eq(messageLinks.threadId, threadId)))
    .run();
}
