// Booking's private links (app-business-core issue 371; the CEO's approval of 12 Dec 2026: they
// work like today's payment and message links). A link is 32 random bytes the holder never has
// to sign in with; only the token's SHA-256 is stored (booking_links), so a database read gives
// nobody a working link, and the route finds the workspace (and the client) from that row —
// the caller names neither. Three kinds:
//
//   client   — /api/bookings/c/<token>: one client's booking page (policy 1: gated to clients).
//   calendar — /api/bookings/ics/<token>: the owner's read-only calendar feed (A4).
//   public   — /api/bookings/p/<token>: the open booking page, which takes bookings only while
//              the owner has opened booking to everyone (booking.access = public).
//
// Making the calendar feed or the open page's link again replaces the old one, so a link that
// was passed on can be stopped. A client may hold several links to their own page (each email
// carries a fresh one, as messaging's notices do); every one opens only that client's page.

import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { bookingLinks } from "@/lib/schema";
import type { AppDatabase } from "@/lib/users";

const TOKEN_BYTES = 32;
/** base64url of 32 bytes: 43 characters of [A-Za-z0-9_-]. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export type BookingLinkKind = "client" | "calendar" | "public";

export interface ResolvedBookingLink {
  tenantId: string;
  kind: BookingLinkKind;
  clientId: string | null;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export const LINK_PATHS: Record<BookingLinkKind, string> = {
  client: "/api/bookings/c/",
  calendar: "/api/bookings/ics/",
  public: "/api/bookings/p/",
};

export function linkPath(kind: BookingLinkKind, token: string): string {
  return `${LINK_PATHS[kind]}${token}`;
}

/** A new link (replacing the old calendar or open-page link); the raw token is returned once and never stored. */
export async function issueBookingLink(
  catalog: AppDatabase,
  tenantId: string,
  kind: BookingLinkKind,
  clientId: string | null,
): Promise<string> {
  if ((kind === "client") !== (clientId !== null)) throw new Error("lib/booking/links.ts: a client link names its client; no other link does.");
  if (kind !== "client") {
    await catalog
      .delete(bookingLinks)
      .where(and(eq(bookingLinks.tenantId, tenantId), eq(bookingLinks.kind, kind), isNull(bookingLinks.clientId)))
      .run();
  }
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  await catalog.insert(bookingLinks).values({ tokenHash: hashToken(token), tenantId, kind, clientId }).run();
  return token;
}

/** What a token opens, or null for one that is malformed, unknown or of another kind. */
export async function resolveBookingLink(
  catalog: AppDatabase,
  token: string,
  kind: BookingLinkKind,
): Promise<ResolvedBookingLink | null> {
  if (!TOKEN_SHAPE.test(token)) return null;
  const rows = await catalog
    .select({ tenantId: bookingLinks.tenantId, kind: bookingLinks.kind, clientId: bookingLinks.clientId })
    .from(bookingLinks)
    .where(eq(bookingLinks.tokenHash, hashToken(token)))
    .limit(1)
    .all();
  const row = rows[0];
  if (!row || row.kind !== kind) return null;
  return { tenantId: row.tenantId, kind: row.kind, clientId: row.clientId };
}
