"use client";

// The interactive half of the Messages page (app-business-core issue 402): the list of
// conversations, the open one with its reply box, the form that starts a conversation, and
// the owner's manual links (a conversation's private link, the workspace's contact link).
// Every write sends this session's request token (lib/csrf.ts). Messages show as plain text.

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { MessagesData } from "./dto";

interface Props {
  csrfToken: string;
  messagingOn: boolean;
  contactOn: boolean;
  data: MessagesData;
}

async function call(url: string, csrfToken: string, method = "POST", body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, data };
}

const EMAILED: Record<string, string> = {
  sent: "Sent. Your client was emailed that there is a new message.",
  held: "Sent. It is your client's quiet hours: they will be emailed that there is a new message when those end.",
  not_sent: "Sent. No email went out (no address, or your client turned emails off): send them the conversation's link if they need it.",
  failed: "Sent, but the email to your client could not go out. Send them the conversation's link instead.",
};

const FIELD = "mt-1 rounded-md border border-input bg-background px-3 py-2";

export function MessagesControls({ csrfToken, messagingOn, contactOn, data }: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const open = data.open;

  // Opening a conversation marks it read.
  useEffect(() => {
    if (open && open.unread > 0) {
      void call(`/api/messages/threads/${open.id}/read`, csrfToken).then(() => router.refresh());
    }
  }, [open, csrfToken, router]);

  function fail(d: Record<string, unknown>) {
    setError(typeof d.error === "string" ? d.error : "Something went wrong. Please try again.");
  }

  async function start(form: HTMLFormElement) {
    setBusy(true);
    setError(null);
    setStatus(null);
    const f = new FormData(form);
    const { ok, data: d } = await call("/api/messages/threads", csrfToken, "POST", {
      clientName: f.get("clientName"),
      clientEmail: f.get("clientEmail"),
      body: f.get("body"),
    });
    setBusy(false);
    if (!ok) return fail(d);
    form.reset();
    setStatus(EMAILED[String(d.emailed)] ?? null);
    router.push(`/dashboard/messages?thread=${String(d.id)}`);
  }

  async function reply(form: HTMLFormElement) {
    if (!open) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    const f = new FormData(form);
    const { ok, data: d } = await call(`/api/messages/threads/${open.id}`, csrfToken, "POST", { body: f.get("body") });
    setBusy(false);
    if (!ok) return fail(d);
    form.reset();
    setStatus(EMAILED[String(d.emailed)] ?? null);
    router.refresh();
  }

  async function makeLink(url: string) {
    setError(null);
    setLink(null);
    const { ok, data: d } = await call(url, csrfToken);
    if (ok && typeof d.url === "string") return setLink(d.url);
    fail(d);
  }

  async function remove() {
    if (!open || !window.confirm(`Delete the conversation with ${open.client}? This cannot be undone.`)) return;
    const { ok, data: d } = await call(`/api/messages/threads/${open.id}`, csrfToken, "DELETE");
    if (!ok) return fail(d);
    router.push("/dashboard/messages");
  }

  return (
    <>
      {error ? (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {status ? (
        <p role="status" className="mt-4 text-sm text-text-secondary">
          {status}
        </p>
      ) : null}
      {link ? (
        <p className="mt-4 text-sm text-text-primary">
          Copy this link and send it yourself (keep it private: anyone with it can read the conversation):{" "}
          <span className="break-all font-mono">{link}</span>
        </p>
      ) : null}

      <section aria-labelledby="conversations" className="mt-6">
        <h2 id="conversations" className="text-lg font-semibold text-text-primary">
          Conversations
        </h2>
        {data.threads.length === 0 ? (
          <p className="mt-2 text-sm text-text-secondary">No conversations yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border rounded-md border border-border">
            {data.threads.map((t) => (
              <li key={t.id} className="p-3 text-sm">
                <Link href={`/dashboard/messages?thread=${t.id}`} aria-current={t.selected ? "true" : undefined} className="font-medium text-text-primary underline">
                  {t.client}
                </Link>
                <span className="ml-2 text-text-secondary">
                  {t.unread > 0 ? `${t.unread} unread · ` : ""}
                  {t.last}
                  {t.hasEmail ? "" : " · no email"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {open ? (
        <section aria-labelledby="open-thread" className="mt-8">
          <h2 id="open-thread" className="text-lg font-semibold text-text-primary">
            {open.client}
          </h2>
          <ol className="mt-2 space-y-3">
            {open.messages.map((m) => (
              <li key={m.id} className="rounded-md border border-border p-3 text-sm">
                <p className="text-text-secondary">
                  {m.mine ? "You" : open.client} · {m.when}
                </p>
                <p className="mt-1 whitespace-pre-wrap text-text-primary">{m.body}</p>
              </li>
            ))}
          </ol>
          <form
            className="mt-3 flex flex-col"
            onSubmit={(e) => {
              e.preventDefault();
              void reply(e.currentTarget);
            }}
          >
            <fieldset disabled={!messagingOn || busy} className="contents">
              <label className="flex flex-col text-sm text-text-primary">
                Your reply
                <textarea name="body" required maxLength={4000} rows={4} className={FIELD} />
              </label>
              <p className="mt-2">
                <button type="submit" className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60">
                  Send reply
                </button>
              </p>
            </fieldset>
          </form>
          <p className="mt-3 flex flex-wrap gap-3 text-sm">
            <button type="button" onClick={() => void makeLink(`/api/messages/threads/${open.id}/link`)} className="rounded-md border border-border px-3 py-2 text-text-primary">
              Copy this conversation&apos;s link
            </button>
            <button type="button" onClick={() => void remove()} className="rounded-md border border-destructive px-3 py-2 text-destructive">
              Delete conversation
            </button>
          </p>
        </section>
      ) : null}

      <section aria-labelledby="new-thread" className="mt-8">
        <h2 id="new-thread" className="text-lg font-semibold text-text-primary">
          New conversation
        </h2>
        <form
          className="mt-3 grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void start(e.currentTarget);
          }}
        >
          <fieldset disabled={!messagingOn || busy} className="contents">
            <label className="flex flex-col text-sm text-text-primary">
              Client name
              <input name="clientName" required maxLength={80} className={FIELD} />
            </label>
            <label className="flex flex-col text-sm text-text-primary">
              Client email (optional)
              <input name="clientEmail" type="email" maxLength={254} className={FIELD} />
            </label>
            <label className="flex flex-col text-sm text-text-primary sm:col-span-2">
              Message
              <textarea name="body" required maxLength={4000} rows={4} className={FIELD} />
            </label>
            <p className="sm:col-span-2">
              <button type="submit" className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60">
                Start conversation
              </button>
            </p>
          </fieldset>
        </form>
      </section>

      {contactOn ? (
        <section aria-labelledby="contact-link" className="mt-8">
          <h2 id="contact-link" className="text-lg font-semibold text-text-primary">
            Contact link
          </h2>
          <p className="mt-1 text-sm text-text-secondary">A link you can share so clients can start a conversation with you.</p>
          <p className="mt-2">
            <button type="button" onClick={() => void makeLink("/api/messages/contact-link")} className="rounded-md border border-border px-3 py-2 text-sm text-text-primary">
              Make a contact link
            </button>
          </p>
        </section>
      ) : null}
    </>
  );
}
