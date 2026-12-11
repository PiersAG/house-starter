// "It is done" (app-business-core issue 786; Matt Murphy #256: "the user isn't watching a
// spinner, they get a notification when it's done"). Sent when a job a person asked for —
// an export, a report — has finished, if they asked to be told. Only the app's name, the
// kind's own fixed words and one link the server builds (lib/jobs/notice.ts): nothing the
// person typed. Built with the `html` tag (./html.ts): every value is escaped as text.

import type { EmailTemplate } from "@/lib/email/send";
import { html, safeUrl } from "@/lib/email/templates/html";
import { renderLayout } from "@/lib/email/templates/layout";

export interface JobDoneData {
  appName: string;
  /** What finished, in the kind's own words: "Your export". */
  what: string;
  /** Where to see it (built by the server). */
  url: string;
}

export const jobDoneTemplate: EmailTemplate<JobDoneData> = {
  name: "job-done",
  render({ appName, what, url }) {
    const subject = `${what} is ready`;
    const bodyHtml = html`
      <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">${what} is ready</h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6">${what} on ${appName} has finished.</p>
      <p style="margin:0 0 24px"><a href="${safeUrl(url)}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-size:15px">Open it</a></p>`;
    const text = [`${what} is ready`, "", `${what} on ${appName} has finished. Open it:`, safeUrl(url)].join("\n");
    return { subject, html: renderLayout({ title: subject, bodyHtml, previewText: subject }), text };
  },
};
