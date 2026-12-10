// The one notice policy (app-business-core #402; comms spec C8, C9). Every capability that
// tells a person something asks `noticeChannels` which channels a notice may use:
//
//   confirmation — booking and cancellation confirmations (booking policy 6;
//                  comms.booking_confirmations is factory-locked on). Never held back by
//                  quiet hours; the person's channels still apply, in-app always.
//   message      — a new message. Off with comms.direct_messaging_enabled; the person's
//                  channels apply, and no email inside their quiet hours (the message
//                  waits on their page).
//   reminder     — only when comms.reminders_enabled is on (default off). Nothing sends a
//                  reminder in version 0: there is no job queue yet (#786). Nothing chases.
//
// In-app is always on: the conversation page and its unread count are the in-app channel.

import "server-only";

import { and, eq } from "drizzle-orm";
import { getSetting } from "@/lib/settings/resolver";
import type { SettingsStores } from "@/lib/settings/types";
import { sendEmail } from "@/lib/email/send";
import { commsClientNoticeTemplate, commsOwnerNoticeTemplate } from "@/lib/email/templates/comms";
import { tenantMeta, users } from "@/lib/schema";
import type { AppDatabase } from "@/lib/users";
import { cleanName } from "@/lib/comms/input";

export type NoticeKind = "confirmation" | "message" | "reminder";
export type Channel = "in_app" | "email";

export interface QuietHours {
  start: string;
  end: string;
  timeZone: string;
}

export interface NoticePrefs {
  directMessaging: boolean;
  bookingConfirmations: boolean;
  remindersEnabled: boolean;
  channels: unknown;
  quietHours: unknown;
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The channels a stored value names; anything unreadable means in-app only (never email on a guess). */
export function readChannels(value: unknown): Set<Channel> {
  const out = new Set<Channel>(["in_app"]);
  if (!Array.isArray(value)) return out;
  if (!value.every((c) => c === "in_app" || c === "email")) return out;
  for (const c of value as Channel[]) out.add(c);
  return out;
}

/** A quiet-hours window, or null when there is none or it cannot be read. */
export function readQuietHours(value: unknown): QuietHours | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { start, end, timeZone } = value as Record<string, unknown>;
  if (typeof start !== "string" || typeof end !== "string" || typeof timeZone !== "string") return null;
  if (!HHMM.test(start) || !HHMM.test(end) || start === end) return null;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone }).format(0);
  } catch {
    return null;
  }
  return { start, end, timeZone };
}

/** True when `now` falls inside the window (which may run past midnight). */
export function insideQuietHours(q: QuietHours, now: Date): boolean {
  const local = new Intl.DateTimeFormat("en-GB", {
    timeZone: q.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  return q.start < q.end ? local >= q.start && local < q.end : local >= q.start || local < q.end;
}

/** The channels a notice of this kind may use for a person with these preferences. */
export function noticeChannels(kind: NoticeKind, prefs: NoticePrefs, now: Date): Set<Channel> {
  const none = new Set<Channel>();
  if (kind === "confirmation") return prefs.bookingConfirmations ? readChannels(prefs.channels) : none;
  if (kind === "message" && !prefs.directMessaging) return none;
  if (kind === "reminder" && !prefs.remindersEnabled) return none;
  const channels = readChannels(prefs.channels);
  const quiet = readQuietHours(prefs.quietHours);
  if (quiet && insideQuietHours(quiet, now)) channels.delete("email");
  return channels;
}

/** A person's notice preferences: the client's own where they set one, else the owner's, else the factory's. */
export async function readPrefs(stores: SettingsStores, clientId?: string): Promise<NoticePrefs> {
  const opts = clientId ? { clientId } : {};
  return {
    directMessaging: (await getSetting<boolean>(stores, "comms.direct_messaging_enabled")) === true,
    bookingConfirmations: (await getSetting<boolean>(stores, "comms.booking_confirmations")) === true,
    remindersEnabled: (await getSetting<boolean>(stores, "comms.reminders_enabled", opts)) === true,
    channels: await getSetting(stores, "comms.notify_channels", opts),
    quietHours: await getSetting(stores, "comms.quiet_hours", opts),
  };
}

/** The name a client's email says wrote to them: the workspace's, when it keeps to the name rule, else the app's. */
export async function senderName(tenant: AppDatabase, appName: string): Promise<string> {
  const rows = await tenant.select({ label: tenantMeta.label }).from(tenantMeta).limit(1).all();
  return cleanName(rows[0]?.label) ?? appName;
}

/** The workspace owner's sign-in address, for the owner's notices. */
export async function ownerEmail(catalog: AppDatabase, tenantId: string): Promise<string | null> {
  const rows = await catalog
    .select({ email: users.email })
    .from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.role, "owner")))
    .limit(1)
    .all();
  return rows[0]?.email ?? null;
}

export interface Mailer {
  sendClientNotice(to: string, data: Parameters<typeof commsClientNoticeTemplate.render>[0]): Promise<unknown>;
  sendOwnerNotice(to: string, data: Parameters<typeof commsOwnerNoticeTemplate.render>[0]): Promise<unknown>;
}

/** The app's own mail path (lib/email/send.ts). */
export const appMailer: Mailer = {
  sendClientNotice: (to, data) => sendEmail(to, commsClientNoticeTemplate, data),
  sendOwnerNotice: (to, data) => sendEmail(to, commsOwnerNoticeTemplate, data),
};
