// Clients' payment links (app-business-core #401; W3.2–W3.3). A link is
// /api/payments/pay/<token>: 32 random bytes the client never has to sign in with. Only
// the token's SHA-256 is stored (payment_links), so a database read gives nobody a
// working link, and the pay route finds the workspace and the request from that row —
// the caller names neither. Making a link is always a manual act of the owner.

import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { paymentLinks } from "@/lib/schema";
import type { AppDatabase } from "@/lib/users";

const TOKEN_BYTES = 32;
/** base64url of 32 bytes: 43 characters of [A-Za-z0-9_-]. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A new link token for one request (the raw token is returned once and never stored). */
export async function issueLink(catalog: AppDatabase, tenantId: string, requestId: string): Promise<string> {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  await catalog.insert(paymentLinks).values({ tokenHash: hashToken(token), tenantId, requestId }).run();
  return token;
}

/** The workspace and request a token opens, or null for a token that is malformed or unknown. */
export async function resolveLink(
  catalog: AppDatabase,
  token: string,
): Promise<{ tenantId: string; requestId: string } | null> {
  if (!TOKEN_SHAPE.test(token)) return null;
  const rows = await catalog
    .select({ tenantId: paymentLinks.tenantId, requestId: paymentLinks.requestId })
    .from(paymentLinks)
    .where(eq(paymentLinks.tokenHash, hashToken(token)))
    .limit(1)
    .all();
  return rows[0] ?? null;
}
