// Messaging notices (app-business-core #402; comms spec M3 and Matt Murphy #35, "phishing
// e-mail from your domain"). A notice never carries the message itself: only the app's
// name, a person's or business's name (character-restricted by lib/comms/input.ts before
// it is stored or placed here) and one link the server builds. The message is read on the
// app's own page. Built with the `html` tag (./html.ts, issue 758): every value is escaped
// as text, and the only link is the template's own, through `safeUrl` (http(s) only).

import type { EmailTemplate } from "@/lib/email/send";
import { html, safeUrl } from "@/lib/email/templates/html";
import { renderLayout } from "@/lib/email/templates/layout";

function button(url: string, label: string) {
  return html`<p style="margin:0 0 24px"><a href="${safeUrl(url)}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-size:15px">${label}</a></p>`;
}

// ── To a client: the owner wrote ─────────────────────────────────────────────

export interface CommsClientNoticeData {
  appName: string;
  /** The business that wrote (the workspace's name, or the app's). */
  fromName: string;
  /** The client's private link to the conversation (built by the server). */
  url: string;
}

export const commsClientNoticeTemplate: EmailTemplate<CommsClientNoticeData> = {
  name: "comms-client-notice",
  render({ appName, fromName, url }) {
    const subject = `${fromName} sent you a message`;
    const bodyHtml = html`
      <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">You have a new message</h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6">${fromName} sent you a message on ${appName}.
        Open it to read it and reply.</p>
      ${button(url, "Read and reply")}
      <p style="margin:0;font-size:13px;line-height:1.6;color:#52525b">You can turn these emails off on the
        message page. Messages are never sent in an email.</p>`;
    const text = [
      "You have a new message",
      "",
      `${fromName} sent you a message on ${appName}. Open it to read it and reply:`,
      safeUrl(url),
      "",
      "You can turn these emails off on the message page. Messages are never sent in an email.",
    ].join("\n");
    return { subject, html: renderLayout({ title: subject, bodyHtml, previewText: subject }), text };
  },
};

// ── To the owner: a client wrote ─────────────────────────────────────────────

export interface CommsOwnerNoticeData {
  appName: string;
  clientName: string;
  /** The owner's Messages page. */
  url: string;
}

export const commsOwnerNoticeTemplate: EmailTemplate<CommsOwnerNoticeData> = {
  name: "comms-owner-notice",
  render({ appName, clientName, url }) {
    const subject = `New message from ${clientName}`;
    const bodyHtml = html`
      <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">New message from ${clientName}</h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6">${clientName} wrote to you on ${appName}.</p>
      ${button(url, "Open Messages")}`;
    const text = [`New message from ${clientName}`, "", `${clientName} wrote to you on ${appName}:`, safeUrl(url)].join("\n");
    return { subject, html: renderLayout({ title: subject, bodyHtml, previewText: subject }), text };
  },
};
