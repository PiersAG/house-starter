// @vitest-environment node
//
// Messaging end to end against real local databases (app-business-core issue 402; comms
// spec C1–C10): the owner starts and writes in conversations, the client reads and replies
// through a private link with no sign-in, starts one through the contact link, chooses
// email or not, and the owner deletes a conversation. A recording mailer stands in for the
// email provider. The capability is switched on for this file only (the template ships it
// off); its off state is held by comms-both-states.test.ts.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import { eq } from "drizzle-orm";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";
import { enabledCapabilities } from "@/config/capabilities";
import { jobsConfig } from "@/config/jobs";
import { messageLinks, settingValues, tenantMeta, users } from "@/lib/schema";
import { setOwnerValue } from "@/lib/settings/values";
import { getSetting } from "@/lib/settings/resolver";
import { getThread, listMessages, listThreads } from "@/lib/comms/threads";
import { hashToken } from "@/lib/comms/links";
import {
  clientReply,
  clientStart,
  CommsRefusal,
  contactLink,
  openClientLink,
  ownerRead,
  ownerWrite,
  removeThread,
  startThread,
  threadLink,
  type Workspace,
} from "@/lib/comms/service";
import type { Mailer } from "@/lib/comms/notify";

const ORIGIN = "https://app.example.com";
let catalog: AppDatabase;
let tenants: Record<string, AppDatabase>;
let sent: { to: string; kind: "client" | "owner"; data: Record<string, unknown>; options?: { delaySeconds?: number; userId?: string | null } }[];
let reports: string[];
let failMail: boolean;
const wasOn = enabledCapabilities.comms;

async function db(role: "catalog" | "tenant"): Promise<AppDatabase> {
  const client = createMigrationDatabase(":memory:");
  await runMigrations(client, { role });
  return drizzle(client) as AppDatabase;
}

const mailer: Mailer = {
  async sendClientNotice(to, data, options) {
    if (failMail) throw new Error("provider down");
    sent.push({ to, kind: "client", data: { ...data }, ...(options ? { options } : {}) });
  },
  async sendOwnerNotice(to, data, options) {
    if (failMail) throw new Error("provider down");
    sent.push({ to, kind: "owner", data: { ...data }, ...(options ? { options } : {}) });
  },
};

function ws(tenantId = "t_a"): Workspace {
  return {
    catalog,
    tenant: tenants[tenantId],
    tenantId,
    origin: ORIGIN,
    appName: "Test App",
    mailer,
    report: async (m) => void reports.push(m),
    now: new Date("2026-12-10T12:00:00Z"),
  };
}
const clientDeps = () => ({ catalog, openTenant: async (id: string) => tenants[id], origin: ORIGIN, appName: "Test App", mailer, report: async (m: string) => void reports.push(m), now: new Date("2026-12-10T12:00:00Z") });
const tokenOf = (url: string) => url.split("/api/messages/c/")[1];

beforeAll(() => {
  enabledCapabilities.comms = true;
});
afterAll(() => {
  enabledCapabilities.comms = wasOn;
});

beforeEach(async () => {
  catalog = await db("catalog");
  tenants = { t_a: await db("tenant"), t_b: await db("tenant") };
  sent = [];
  reports = [];
  failMail = false;
  await catalog.insert(users).values({ id: "u_a", email: "owner-a@example.com", passwordHash: "x", tenantId: "t_a" }).run();
  await tenants.t_a.insert(tenantMeta).values({ id: "m_a", tenantId: "t_a", label: "Sam's Dog Training" }).run();
});

const START = { clientName: "Alex O'Neill", clientEmail: "Alex@Example.com", body: "Hello Alex,\nsee you Tuesday." };

describe("the owner (C1, C2, C4, C5)", () => {
  it("starts a conversation: stored in the owner's own database, the client emailed a notice without the message", async () => {
    const { id, emailed } = await startThread(ws(), START);
    expect(emailed).toBe("sent");
    const thread = (await getThread(tenants.t_a, id))!;
    expect(thread).toMatchObject({ clientName: "Alex O'Neill", clientEmail: "alex@example.com", startedBy: "owner", clientUnread: 1 });
    expect((await listMessages(tenants.t_a, id)).map((m) => m.body)).toEqual(["Hello Alex,\nsee you Tuesday."]);
    expect(await listThreads(tenants.t_b)).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "alex@example.com", kind: "client", data: { appName: "Test App", fromName: "Sam's Dog Training" } });
    expect(JSON.stringify(sent[0].data)).not.toContain("Tuesday");
    expect(String(sent[0].data.url)).toMatch(/^https:\/\/app\.example\.com\/api\/messages\/c\/[A-Za-z0-9_-]{43}$/);
  });

  it("refuses a name that could carry a link or markup, a missing message and a bad email", async () => {
    for (const clientName of ["", "<b>x</b>", "visit https://evil.example", "a@b.com", "x".repeat(81)]) {
      await expect(startThread(ws(), { ...START, clientName })).rejects.toMatchObject({ status: 400 });
    }
    await expect(startThread(ws(), { ...START, body: "   " })).rejects.toBeInstanceOf(CommsRefusal);
    await expect(startThread(ws(), { ...START, body: "x".repeat(4001) })).rejects.toMatchObject({ status: 400 });
    await expect(startThread(ws(), { ...START, clientEmail: "not-an-email" })).rejects.toMatchObject({ status: 400 });
    expect(await listThreads(tenants.t_a)).toEqual([]);
  });

  it("with no client email, nothing is emailed; the owner copies the private link instead", async () => {
    const { id, emailed } = await startThread(ws(), { ...START, clientEmail: "" });
    expect(emailed).toBe("not_sent");
    expect(sent).toEqual([]);
    const url = await threadLink(ws(), id);
    const view = await openClientLink({ catalog, openTenant: async (t) => tenants[t], appName: "Test App" }, tokenOf(url));
    expect(view.kind).toBe("thread");
  });

  it("writes in a conversation of its own only; another workspace's id is not found", async () => {
    const { id } = await startThread(ws(), START);
    await ownerWrite(ws(), id, "Second message");
    expect((await listMessages(tenants.t_a, id)).map((m) => m.body)).toEqual(["Hello Alex,\nsee you Tuesday.", "Second message"]);
    await expect(ownerWrite(ws("t_b"), id, "x")).rejects.toMatchObject({ status: 404 });
    await expect(threadLink(ws("t_b"), id)).rejects.toMatchObject({ status: 404 });
  });

  it("inside the client's quiet hours the notice is held until they end (queue on), or not sent (queue off) — issue 786", async () => {
    // 12:00 UTC is inside a 11:00–13:30 London window; it ends in 90 minutes.
    await setOwnerValue(tenants.t_a, "comms.quiet_hours", { start: "11:00", end: "13:30", timeZone: "Europe/London" });
    const { emailed } = await startThread(ws(), START);
    if (jobsConfig.enabled) {
      expect(emailed).toBe("held");
      expect(sent).toHaveLength(1);
      // held, and tied to the workspace owner's account so erasing it removes the email (issue 1416)
      expect(sent[0].options).toEqual({ delaySeconds: 90 * 60, userId: "u_a" });
    } else {
      expect(emailed).toBe("not_sent");
      expect(sent).toEqual([]);
    }
  });

  it("a failed email is recorded, not swallowed, and the message is kept", async () => {
    failMail = true;
    const { id, emailed } = await startThread(ws(), START);
    expect(emailed).toBe("failed");
    expect(reports).toEqual(["comms: the client's notice email could not be sent"]);
    expect(await listMessages(tenants.t_a, id)).toHaveLength(1);
  });

  it("with messaging switched off, writing is refused and conversations stay readable (C10)", async () => {
    const { id } = await startThread(ws(), START);
    await setOwnerValue(tenants.t_a, "comms.direct_messaging_enabled", false);
    await expect(ownerWrite(ws(), id, "x")).rejects.toMatchObject({ status: 409 });
    await expect(startThread(ws(), START)).rejects.toMatchObject({ status: 409 });
    expect(await listMessages(tenants.t_a, id)).toHaveLength(1);
  });
});

describe("the client, through the private link (C6)", () => {
  async function opened() {
    const { id } = await startThread(ws(), START);
    const token = tokenOf(String(sent[0].data.url));
    return { id, token };
  }

  it("reads the conversation with no sign-in, which marks it read for them", async () => {
    const { id, token } = await opened();
    const view = await openClientLink({ catalog, openTenant: async (t) => tenants[t], appName: "Test App" }, token);
    expect(view).toMatchObject({ kind: "thread", fromName: "Sam's Dog Training", emailMe: true, canWrite: true });
    expect((await getThread(tenants.t_a, id))!.clientUnread).toBe(0);
  });

  it("only the link's hash is stored", async () => {
    const { token } = await opened();
    const rows = await catalog.select().from(messageLinks).all();
    expect(rows.map((r) => r.tokenHash)).toEqual([hashToken(token)]);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("replies: the owner sees it unread and is emailed a notice without the message", async () => {
    const { id, token } = await opened();
    sent = [];
    await clientReply(clientDeps(), token, { body: "Tuesday is fine, secret details", emailMe: true });
    expect((await listMessages(tenants.t_a, id)).map((m) => m.sender)).toEqual(["owner", "client"]);
    expect((await getThread(tenants.t_a, id))!.ownerUnread).toBe(1);
    // the waiting email is tied to the owner's account, so erasing it removes the email (issue 1416)
    expect(sent).toEqual([{ to: "owner-a@example.com", kind: "owner", data: { appName: "Test App", clientName: "Alex O'Neill", url: `${ORIGIN}/dashboard/messages` }, options: { userId: "u_a" } }]);
    await ownerRead(ws(), id);
    expect((await getThread(tenants.t_a, id))!.ownerUnread).toBe(0);
  });

  it("turns email off, and the next notice respects it (settings-registry-spec §8 item 5)", async () => {
    const { id, token } = await opened();
    await clientReply(clientDeps(), token, { body: undefined, emailMe: false });
    expect(await getSetting(ws(), "comms.notify_channels", { clientId: id })).toEqual(["in_app"]);
    sent = [];
    expect((await ownerWrite(ws(), id, "Are you still coming?")).emailed).toBe("not_sent");
    expect(sent).toEqual([]);
    await clientReply(clientDeps(), token, { body: undefined, emailMe: true });
    expect((await ownerWrite(ws(), id, "Again")).emailed).toBe("sent");
  });

  it("a link that is not one, or is for a deleted conversation, finds nothing", async () => {
    const { id, token } = await opened();
    const deps = { catalog, openTenant: async (t: string) => tenants[t], appName: "Test App" };
    expect((await openClientLink(deps, "B".repeat(43))).kind).toBe("not_found");
    await removeThread(ws(), id);
    expect((await openClientLink(deps, token)).kind).toBe("not_found");
    await expect(clientReply(clientDeps(), token, { body: "x", emailMe: true })).rejects.toMatchObject({ status: 404 });
  });
});

describe("the client starts a conversation through the contact link (C7)", () => {
  it("creates a conversation, emails nobody at the given address, tells the owner, and hands the client their own link", async () => {
    const contact = tokenOf(await contactLink(ws()));
    const { threadPath } = await clientStart(clientDeps(), contact, { clientName: "Jo Bloggs", clientEmail: "victim@example.com", body: "Do you have space in January?" });
    const [thread] = await listThreads(tenants.t_a);
    expect(thread).toMatchObject({ clientName: "Jo Bloggs", startedBy: "client", ownerUnread: 1 });
    expect(sent.map((s) => s.to)).toEqual(["owner-a@example.com"]);
    const view = await openClientLink({ catalog, openTenant: async (t) => tenants[t], appName: "Test App" }, threadPath.split("/c/")[1]);
    expect(view.kind).toBe("thread");
  });

  it("is refused while comms.client_can_initiate is off", async () => {
    const contact = tokenOf(await contactLink(ws()));
    await setOwnerValue(tenants.t_a, "comms.client_can_initiate", false);
    await expect(contactLink(ws())).rejects.toMatchObject({ status: 409 });
    await expect(clientStart(clientDeps(), contact, { clientName: "Jo", clientEmail: "", body: "hi" })).rejects.toMatchObject({ status: 409 });
    const view = await openClientLink({ catalog, openTenant: async (t) => tenants[t], appName: "Test App" }, contact);
    expect(view).toMatchObject({ kind: "contact", open: false });
    expect(await listThreads(tenants.t_a)).toEqual([]);
  });

  it("a conversation link cannot start a conversation, nor a contact link take a reply", async () => {
    const { id } = await startThread(ws(), START);
    const thread = tokenOf(await threadLink(ws(), id));
    const contact = tokenOf(await contactLink(ws()));
    await expect(clientStart(clientDeps(), thread, { clientName: "Jo", clientEmail: "", body: "hi" })).rejects.toMatchObject({ status: 404 });
    await expect(clientReply(clientDeps(), contact, { body: "hi", emailMe: true })).rejects.toMatchObject({ status: 404 });
  });
});

describe("deleting a conversation (C3)", () => {
  it("removes its messages, every link to it and the client's saved preferences", async () => {
    const { id } = await startThread(ws(), START);
    await threadLink(ws(), id);
    const token = tokenOf(String(sent[0].data.url));
    await clientReply(clientDeps(), token, { body: undefined, emailMe: false });
    await removeThread(ws(), id);
    expect(await getThread(tenants.t_a, id)).toBeNull();
    expect(await listMessages(tenants.t_a, id)).toEqual([]);
    expect(await catalog.select().from(messageLinks).where(eq(messageLinks.threadId, id)).all()).toEqual([]);
    expect(await tenants.t_a.select().from(settingValues).where(eq(settingValues.clientId, id)).all()).toEqual([]);
  });
});
