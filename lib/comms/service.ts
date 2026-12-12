// Messaging (`comms`, app-business-core #402; wiki/specs/comms-capability-spec.md in
// app-business-core): what the owner's routes and the client's page do. Every message is
// a person's act (M1); clients reach their conversation through a private link (M2); a
// notice email never carries the message (M3). The catalog, the workspace's database and
// the mail path are passed in, so the tests run all of it against real local databases.

import "server-only";

import { getSetting } from "@/lib/settings/resolver";
import { deleteValue, setClientValue } from "@/lib/settings/values";
import type { AppDatabase } from "@/lib/users";
import { CommsRefusal, optionalEmail, requireBody, requireName } from "@/lib/comms/input";
import { issueLink, linkPath, removeThreadLinks, resolveLink } from "@/lib/comms/links";
import { addMessage, createThread, deleteThread, getThread, listMessages, markRead } from "@/lib/comms/threads";
import { noticeChannels, ownerAccount, quietHoldSeconds, readPrefs, senderName, type Mailer, type NoticePrefs } from "@/lib/comms/notify";
import { jobsConfig } from "@/config/jobs";
import type { Message, MessageThread } from "@/lib/schema";

export { CommsRefusal } from "@/lib/comms/input";

/** The client-scoped preferences a client can hold (deleted with their conversation). */
export const CLIENT_SCOPED_KEYS = ["comms.notify_channels", "comms.reminders_enabled", "comms.quiet_hours"] as const;

/** What happened to the email a write could send. */
/** "held": inside the person's quiet hours, queued to be emailed when they end (issue 786). */
export type Emailed = "sent" | "held" | "not_sent" | "failed";

export interface Workspace {
  catalog: AppDatabase;
  tenant: AppDatabase;
  tenantId: string;
  origin: string;
  appName: string;
  mailer: Mailer;
  /** Where a failed send is recorded (the app's error log); never swallowed. */
  report: (message: string, err: unknown) => Promise<void>;
  now?: Date;
}

const stores = (w: Pick<Workspace, "catalog" | "tenant">) => ({ catalog: w.catalog, tenant: w.tenant });

async function requireMessaging(w: Pick<Workspace, "catalog" | "tenant">): Promise<void> {
  if ((await getSetting<boolean>(stores(w), "comms.direct_messaging_enabled")) !== true) {
    throw new CommsRefusal("Messaging is switched off in this app's settings.", 409);
  }
}

async function threadOr404(tenant: AppDatabase, id: string): Promise<MessageThread> {
  const thread = await getThread(tenant, id);
  if (!thread) throw new CommsRefusal("That conversation does not exist.", 404);
  return thread;
}

/**
 * Inside quiet hours, the seconds to hold a message notice's email (issue 786, C8): with the
 * background queue on it is sent when the window ends; with it off it is not sent (as before).
 */
function holdFor(prefs: NoticePrefs, now: Date): number | null {
  return jobsConfig.enabled ? quietHoldSeconds("message", prefs, now) : null;
}

/** Email the client that the owner wrote, when their preferences allow it (C8). */
async function noticeToClient(w: Workspace, thread: MessageThread): Promise<Emailed> {
  if (!thread.clientEmail) return "not_sent";
  const now = w.now ?? new Date();
  const prefs = await readPrefs(stores(w), thread.id);
  const hold = holdFor(prefs, now);
  if (!noticeChannels("message", prefs, now).has("email") && hold === null) return "not_sent";
  try {
    const token = await issueLink(w.catalog, w.tenantId, "thread", thread.id);
    // The waiting email belongs to the workspace owner's account: erasing it removes it (issue 1416).
    const owner = await ownerAccount(w.catalog, w.tenantId);
    await w.mailer.sendClientNotice(
      thread.clientEmail,
      { appName: w.appName, fromName: await senderName(w.tenant, w.appName), url: `${w.origin}${linkPath(token)}` },
      { userId: owner?.id ?? null, ...(hold === null ? {} : { delaySeconds: hold }) },
    );
    return hold === null ? "sent" : "held";
  } catch (err) {
    await w.report("comms: the client's notice email could not be sent", err);
    return "failed";
  }
}

/** Email the owner that a client wrote, when the owner's own preferences allow it (C8). */
async function noticeToOwner(w: Workspace, thread: MessageThread): Promise<Emailed> {
  const now = w.now ?? new Date();
  const prefs = await readPrefs(stores(w));
  const hold = holdFor(prefs, now);
  if (!noticeChannels("message", prefs, now).has("email") && hold === null) return "not_sent";
  const owner = await ownerAccount(w.catalog, w.tenantId);
  if (!owner) return "not_sent";
  try {
    await w.mailer.sendOwnerNotice(
      owner.email,
      { appName: w.appName, clientName: thread.clientName, url: `${w.origin}/dashboard/messages` },
      { userId: owner.id, ...(hold === null ? {} : { delaySeconds: hold }) },
    );
    return hold === null ? "sent" : "held";
  } catch (err) {
    await w.report("comms: the owner's notice email could not be sent", err);
    return "failed";
  }
}

// ── The owner ────────────────────────────────────────────────────────────────

export interface StartInput {
  clientName: unknown;
  clientEmail: unknown;
  body: unknown;
}

/** C1: the owner starts a conversation with a client. */
export async function startThread(w: Workspace, input: StartInput): Promise<{ id: string; emailed: Emailed }> {
  await requireMessaging(w);
  const clientName = requireName(input.clientName);
  const clientEmail = optionalEmail(input.clientEmail);
  const body = requireBody(input.body);
  const id = await createThread(w.tenant, { clientName, clientEmail, startedBy: "owner" });
  await addMessage(w.tenant, id, "owner", body);
  return { id, emailed: await noticeToClient(w, (await getThread(w.tenant, id))!) };
}

/** C2: the owner writes in a conversation. */
export async function ownerWrite(w: Workspace, threadId: string, body: unknown): Promise<{ emailed: Emailed }> {
  await requireMessaging(w);
  const text = requireBody(body);
  const thread = await threadOr404(w.tenant, threadId);
  await addMessage(w.tenant, thread.id, "owner", text);
  await markRead(w.tenant, thread.id, "owner");
  return { emailed: await noticeToClient(w, thread) };
}

/** C4: the owner has read a conversation. */
export async function ownerRead(w: Pick<Workspace, "tenant">, threadId: string): Promise<void> {
  const thread = await threadOr404(w.tenant, threadId);
  await markRead(w.tenant, thread.id, "owner");
}

/** C3: the owner deletes a conversation — its messages, links and the client's preferences. */
export async function removeThread(w: Pick<Workspace, "catalog" | "tenant" | "tenantId">, threadId: string): Promise<void> {
  const thread = await threadOr404(w.tenant, threadId);
  await removeThreadLinks(w.catalog, w.tenantId, thread.id);
  for (const key of CLIENT_SCOPED_KEYS) await deleteValue(w.tenant, key, "client", thread.id, { actor: "owner" });
  await deleteThread(w.tenant, thread.id);
}

/** C5: a private link to one conversation, for the owner to send by hand. */
export async function threadLink(w: Pick<Workspace, "catalog" | "tenant" | "tenantId" | "origin">, threadId: string): Promise<string> {
  const thread = await threadOr404(w.tenant, threadId);
  return `${w.origin}${linkPath(await issueLink(w.catalog, w.tenantId, "thread", thread.id))}`;
}

/** C7: the workspace's contact link, through which a client may start a conversation. */
export async function contactLink(w: Pick<Workspace, "catalog" | "tenant" | "tenantId" | "origin">): Promise<string> {
  await requireMessaging(w);
  if ((await getSetting<boolean>(stores(w), "comms.client_can_initiate")) !== true) {
    throw new CommsRefusal("Clients starting conversations is switched off in this app's settings.", 409);
  }
  return `${w.origin}${linkPath(await issueLink(w.catalog, w.tenantId, "contact", null))}`;
}

// ── The client (no sign-in: the link is the only key) ────────────────────────

export type ClientView =
  | { kind: "thread"; thread: MessageThread; messages: Message[]; emailMe: boolean; canWrite: boolean; fromName: string }
  | { kind: "contact"; open: boolean; fromName: string }
  | { kind: "not_found" };

export interface ClientDeps {
  catalog: AppDatabase;
  openTenant: (tenantId: string) => Promise<AppDatabase>;
}

/** What a client's link opens (C6, C7). Opening a conversation marks it read for the client. */
export async function openClientLink(d: ClientDeps & { appName: string }, token: string): Promise<ClientView> {
  const link = await resolveLink(d.catalog, token);
  if (!link) return { kind: "not_found" };
  const tenant = await d.openTenant(link.tenantId);
  const s = { catalog: d.catalog, tenant };
  const fromName = await senderName(tenant, d.appName);
  if (link.kind === "contact") {
    const open =
      (await getSetting<boolean>(s, "comms.direct_messaging_enabled")) === true &&
      (await getSetting<boolean>(s, "comms.client_can_initiate")) === true;
    return { kind: "contact", open, fromName };
  }
  const thread = link.threadId ? await getThread(tenant, link.threadId) : null;
  if (!thread) return { kind: "not_found" };
  await markRead(tenant, thread.id, "client");
  const prefs = await readPrefs(s, thread.id);
  const emailMe = Array.isArray(prefs.channels) && (prefs.channels as unknown[]).includes("email");
  return { kind: "thread", thread, messages: await listMessages(tenant, thread.id), emailMe, canWrite: prefs.directMessaging, fromName };
}

type ClientWorkspace = Omit<Workspace, "catalog" | "tenant" | "tenantId"> & ClientDeps;

/** C6: the client replies in their conversation, and says whether to email them. */
export async function clientReply(
  d: ClientWorkspace,
  token: string,
  input: { body: unknown; emailMe: boolean },
): Promise<{ emailed: Emailed }> {
  const link = await resolveLink(d.catalog, token);
  if (!link || link.kind !== "thread" || !link.threadId) throw new CommsRefusal("This link is not valid.", 404);
  const tenant = await d.openTenant(link.tenantId);
  const w: Workspace = { ...d, tenant, tenantId: link.tenantId };
  const thread = await threadOr404(tenant, link.threadId);
  await setClientValue(tenant, "comms.notify_channels", thread.id, input.emailMe ? ["in_app", "email"] : ["in_app"], { actor: "client" });
  if (input.body === undefined || input.body === "") return { emailed: "not_sent" };
  await requireMessaging(w);
  const body = requireBody(input.body);
  await addMessage(tenant, thread.id, "client", body);
  await markRead(tenant, thread.id, "client");
  return { emailed: await noticeToOwner(w, thread) };
}

/**
 * C7: a client starts a conversation through the workspace's contact link. The app emails
 * nobody at the address given here — only the owner is told. The client is given their own
 * conversation's link to keep.
 */
export async function clientStart(
  d: ClientWorkspace,
  token: string,
  input: { clientName: unknown; clientEmail: unknown; body: unknown },
): Promise<{ threadPath: string; emailed: Emailed }> {
  const link = await resolveLink(d.catalog, token);
  if (!link || link.kind !== "contact") throw new CommsRefusal("This link is not valid.", 404);
  const tenant = await d.openTenant(link.tenantId);
  const w: Workspace = { ...d, tenant, tenantId: link.tenantId };
  await requireMessaging(w);
  if ((await getSetting<boolean>(stores(w), "comms.client_can_initiate")) !== true) {
    throw new CommsRefusal("This business is not taking new messages here.", 409);
  }
  const clientName = requireName(input.clientName, "your");
  const clientEmail = optionalEmail(input.clientEmail);
  const body = requireBody(input.body);
  const id = await createThread(tenant, { clientName, clientEmail, startedBy: "client" });
  await addMessage(tenant, id, "client", body);
  await markRead(tenant, id, "client");
  const own = await issueLink(d.catalog, link.tenantId, "thread", id);
  return { threadPath: linkPath(own), emailed: await noticeToOwner(w, (await getThread(tenant, id))!) };
}
