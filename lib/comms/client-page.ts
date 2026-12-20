// The page a client sees at their private link (app-business-core #402; comms spec C6, C7).
// Plain HTML with no script, so it needs no session, no cookie and no nonce; the edge
// middleware still sets its security headers. Built with the escaping `html` tag
// (lib/email/templates/html.ts, issue 758): every message, name and value is inert text —
// a message can never become a tag, a link or a script (Matt Murphy #35). A form posts back
// to the same address (same origin only, lib/csrf.ts verifySameOrigin).

import "server-only";

import { PLAIN } from "@/lib/plain-page-colours";
import { html, type SafeHtml } from "@/lib/email/templates/html";
import { BODY_MAX, NAME_MAX } from "@/lib/comms/input";
import type { Message, MessageThread } from "@/lib/schema";
import { formatDateTime, type LocaleContext } from "@/lib/locale/format";

const FIELD = `display:block;width:100%;box-sizing:border-box;margin-top:.25rem;padding:.5rem;font:inherit;border:1px solid ${PLAIN.border};border-radius:.375rem`;
const BUTTON = `margin-top:.75rem;padding:.5rem 1rem;font:inherit;background:${PLAIN.ink};color:${PLAIN.paper};border:0;border-radius:.375rem`;


export function pageResponse(status: number, title: string, appName: string, body: SafeHtml): Response {
  const doc = html`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${title} — ${appName}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:36rem;margin:2rem auto;padding:0 1rem;line-height:1.5;color:${PLAIN.ink}">
<main><h1 style="font-size:1.4rem">${title}</h1>${body}</main></body></html>`;
  return new Response(doc.value, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

export function notice(text: string): SafeHtml {
  return html`<p>${text}</p>`;
}

function errorLine(error: string | null): SafeHtml | null {
  return error ? html`<p role="alert" style="color:${PLAIN.error};font-weight:600">${error}</p>` : null;
}

export function threadBody(v: {
  thread: MessageThread;
  messages: Message[];
  fromName: string;
  emailMe: boolean;
  canWrite: boolean;
  action: string;
  error: string | null;
  saved: boolean;
  /** The client's region and time zone (issue 522). */
  reader: LocaleContext;
}): SafeHtml {
  const items = v.messages.map(
    (m) => html`<li style="margin:0 0 1rem;padding:.75rem;border:1px solid ${PLAIN.hairline};border-radius:.5rem">
<p style="margin:0;font-size:.85rem;color:${PLAIN.muted}">${m.sender === "owner" ? v.fromName : "You"} · ${formatDateTime(m.createdAt, v.reader)}</p>
<p style="margin:.25rem 0 0;white-space:pre-wrap">${m.body}</p></li>`,
  );
  const write = v.canWrite
    ? html`<label for="body">Your reply</label>
<textarea id="body" name="body" rows="5" maxlength="${BODY_MAX}" style="${FIELD}"></textarea>`
    : html`<p>${v.fromName} has switched replies off for now.</p>`;
  return html`<p>Your conversation with ${v.fromName}. Keep this link private: anyone who has it can read it.</p>
${errorLine(v.error)}${v.saved ? html`<p role="status">Saved.</p>` : null}
<ol style="list-style:none;padding:0">${items}</ol>
<form method="post" action="${v.action}">
${write}
<p><label><input type="checkbox" name="email_me" value="1"${v.emailMe ? html` checked` : null}> Email me when there is a new message (the email never includes the message)</label></p>
<button type="submit" style="${BUTTON}">${v.canWrite ? "Send" : "Save"}</button>
</form>`;
}

export function contactBody(v: { fromName: string; action: string; error: string | null }): SafeHtml {
  return html`<p>Send a message to ${v.fromName}. You will be given a private link to your conversation.</p>
${errorLine(v.error)}
<form method="post" action="${v.action}">
<p><label for="name">Your name</label><input id="name" name="name" required maxlength="${NAME_MAX}" style="${FIELD}"></p>
<p><label for="email">Your email (optional)</label><input id="email" name="email" type="email" maxlength="254" style="${FIELD}"></p>
<p><label for="body">Your message</label><textarea id="body" name="body" rows="5" required maxlength="${BODY_MAX}" style="${FIELD}"></textarea></p>
<button type="submit" style="${BUTTON}">Send</button>
</form>`;
}
