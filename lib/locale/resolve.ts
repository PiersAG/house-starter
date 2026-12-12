// Whose region and time zone (app-business-core issue 522). Finds the LocaleContext a page,
// an email or a held email is written for, and stores each account's own:
//
//   • an account's stored region and time zone (lib/schema.ts users.locale, users.time_zone)
//     come first;
//   • on a page, what is not stored yet comes from the request: the browser's languages
//     (Accept-Language) for the region and the connection's time zone (Vercel's
//     x-vercel-ip-timezone) for the zone;
//   • anything still unknown is the app's default (config/locale.ts).
//
// A value is stored only when it is a region the app offers and a time zone the runtime
// knows; anything else is refused, never stored.

import "server-only";

import { eq } from "drizzle-orm";
import { localeConfig } from "@/config/locale";
import { users } from "@/lib/schema";
import type { AppDatabase } from "@/lib/users";
import { DEFAULT_LOCALE_CONTEXT, type LocaleContext } from "@/lib/locale/format";
import { isTimeZone } from "@/lib/locale/time-zone";

/** True for a region the app offers (config/locale.ts locales). */
export function isOfferedLocale(value: unknown): value is string {
  return typeof value === "string" && localeConfig.locales.includes(value);
}

/**
 * The offered region a browser prefers, from its Accept-Language header, or null. Only an
 * exact region counts ("en-US"); a bare language ("en") says nothing about the region.
 */
export function pickLocale(acceptLanguage: string | null | undefined): string | null {
  if (!acceptLanguage) return null;
  const wanted = acceptLanguage
    .split(",")
    .slice(0, 20)
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => /^\s*q=([0-9.]+)\s*$/.exec(p)?.[1]).find(Boolean);
      return { tag: tag.trim().toLowerCase(), q: q === undefined ? 1 : Number(q), i };
    })
    .filter((w) => w.tag && Number.isFinite(w.q) && w.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const w of wanted) {
    const found = localeConfig.locales.find((l) => l.toLowerCase() === w.tag);
    if (found) return found;
  }
  return null;
}

/** What is stored on an account, as far as it is usable. */
export interface StoredLocale {
  locale: string | null;
  timeZone: string | null;
}

/** An account's stored region and time zone; null for each one not stored (or no longer usable). */
export async function storedLocale(db: AppDatabase, userId: string): Promise<StoredLocale> {
  const rows = await db
    .select({ locale: users.locale, timeZone: users.timeZone })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
    .all();
  const locale = rows[0]?.locale;
  const timeZone = rows[0]?.timeZone;
  return { locale: isOfferedLocale(locale) ? locale : null, timeZone: isTimeZone(timeZone) ? timeZone : null };
}

/** Fill what is missing, in order, from each source; the app's default last. */
export function mergeLocale(...sources: Array<Partial<StoredLocale> | null | undefined>): LocaleContext {
  let locale: string | null = null;
  let timeZone: string | null = null;
  for (const s of sources) {
    if (!s) continue;
    if (!locale && isOfferedLocale(s.locale)) locale = s.locale;
    if (!timeZone && isTimeZone(s.timeZone)) timeZone = s.timeZone;
  }
  return { locale: locale ?? DEFAULT_LOCALE_CONTEXT.locale, timeZone: timeZone ?? DEFAULT_LOCALE_CONTEXT.timeZone };
}

/** The context an email to an account is written in: what it stored, else the app's default. */
export async function userLocaleContext(db: AppDatabase, userId: string | null | undefined): Promise<LocaleContext> {
  if (!userId) return { ...DEFAULT_LOCALE_CONTEXT };
  return mergeLocale(await storedLocale(db, userId));
}

/** What a request's own headers say about its region and time zone. */
export function headerLocale(headers: Pick<Headers, "get">): StoredLocale {
  const zone = (headers.get("x-vercel-ip-timezone") ?? "").trim();
  return { locale: pickLocale(headers.get("accept-language")), timeZone: isTimeZone(zone) ? zone : null };
}

/**
 * The context a page is written in: the signed-in account's stored values, then the
 * request's headers, then the app's default.
 */
export async function requestLocaleContext(db: AppDatabase, userId: string | null | undefined): Promise<LocaleContext> {
  const { headers } = await import("next/headers");
  const fromRequest = headerLocale(await headers());
  if (!userId) return mergeLocale(fromRequest);
  return mergeLocale(await storedLocale(db, userId), fromRequest);
}

export type SaveLocaleResult = { ok: true } | { ok: false; error: string };

/** Store an account's region and time zone (/account). Refuses anything not offered or not known. */
export async function saveUserLocale(
  db: AppDatabase,
  userId: string,
  value: { locale: unknown; timeZone: unknown },
): Promise<SaveLocaleResult> {
  if (!isOfferedLocale(value.locale)) return { ok: false, error: "Choose one of the regions listed." };
  if (!isTimeZone(value.timeZone)) return { ok: false, error: "Choose one of the time zones listed." };
  await db.update(users).set({ locale: value.locale, timeZone: value.timeZone }).where(eq(users.id, userId)).run();
  return { ok: true };
}

/**
 * The first time an account opens the app with no time zone stored: store the zone its browser
 * reports, and, when no region is stored, the region its browser prefers. Never overwrites a
 * value the person chose. Returns false when the zone is not one the runtime knows.
 */
export async function rememberBrowserLocale(
  db: AppDatabase,
  userId: string,
  browser: { timeZone: unknown; locale: string | null },
): Promise<boolean> {
  if (!isTimeZone(browser.timeZone)) return false;
  const stored = await storedLocale(db, userId);
  if (stored.timeZone) return true;
  const set: { timeZone: string; locale?: string } = { timeZone: browser.timeZone };
  if (!stored.locale && isOfferedLocale(browser.locale)) set.locale = browser.locale;
  await db.update(users).set(set).where(eq(users.id, userId)).run();
  return true;
}
