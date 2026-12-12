// The owner's Messages page (app-business-core issue 402; comms spec C1–C5, C7): every
// conversation with a client, unread first; the open one's messages and a reply box; a
// form to start a conversation; a private link to copy for a conversation, and the
// workspace's contact link. Nothing is sent or chased automatically: every message is the
// owner's own act, and a client is emailed only a notice, never the message.
//
// Behind the `comms` capability: with it off the edge middleware answers 404 here
// (lib/capabilities/routes.ts), and the page repeats the check.

import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { csrfTokenFor } from "@/lib/csrf";
import { isCapabilityEnabled } from "@/lib/capabilities/flags";
import { getTenantDb } from "@/lib/tenant-context";
import { getSetting } from "@/lib/settings/resolver";
import { getThread, listMessages, listThreads } from "@/lib/comms/threads";
import { MessagesControls } from "./MessagesControls";
import { formatDateTime } from "@/lib/locale/format";
import { requestLocaleContext } from "@/lib/locale/resolve";
import { MessagesDto } from "./dto";

export const metadata = { title: "Messages" };

const ID = /^[0-9a-f-]{36}$/;


export default async function MessagesPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isCapabilityEnabled("comms")) notFound();
  const session = await auth();
  if (!session?.user) redirect("/login");
  const csrfToken = csrfTokenFor(session) ?? "";
  // Times in the owner's own time zone and region (issue 522).
  const reader = await requestLocaleContext(catalogDb, session.user.id);
  const when = (d: Date) => formatDateTime(d, reader);
  const tenant = await getTenantDb();
  const stores = { tenant, catalog: catalogDb };
  const messagingOn = (await getSetting<boolean>(stores, "comms.direct_messaging_enabled")) === true;
  const contactOn = messagingOn && (await getSetting<boolean>(stores, "comms.client_can_initiate")) === true;

  const params = (await props.searchParams) ?? {};
  const wanted = typeof params.thread === "string" && ID.test(params.thread) ? params.thread : null;
  const open = wanted ? await getThread(tenant, wanted) : null;

  const threads = (await listThreads(tenant)).map((t) => ({
    id: t.id,
    client: t.clientName,
    hasEmail: t.clientEmail != null,
    unread: t.ownerUnread,
    last: when(t.lastMessageAt),
    selected: open?.id === t.id,
  }));
  const openView =
    open
      ? {
          id: open.id,
          client: open.clientName,
          unread: open.ownerUnread,
          messages: (await listMessages(tenant, open.id)).map((m) => ({ id: m.id, mine: m.sender === "owner", body: m.body, when: when(m.createdAt) })),
        }
      : null;

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col p-4 sm:p-6">
      <header className="border-b border-border pb-4">
        <h1 className="text-xl font-semibold text-text-primary">Messages</h1>
        <p className="mt-1 text-sm text-text-secondary">
          Talk with your clients. Clients read and reply through a private link; an email tells them there is a
          message (only if they want one), and never includes the message. Nothing is sent automatically.
        </p>
        {!messagingOn ? (
          <p className="mt-2 text-sm text-text-secondary">Messaging is switched off in your settings: conversations can be read but not written.</p>
        ) : null}
      </header>
      <MessagesControls csrfToken={csrfToken} messagingOn={messagingOn} contactOn={contactOn} data={MessagesDto.from({ threads, open: openView })} />
    </main>
  );
}
