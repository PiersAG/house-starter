// @vitest-environment node
//
// The one notice policy (app-business-core issue 402; comms spec C8, C9) and the notice
// emails' abuse test (Matt Murphy #35, "phishing e-mail from your domain": every
// user-supplied value through the escaping `html` tag into text-only placeholders, links
// server-fixed, name-type fields character-restricted, and an abuse test with HTML, URL and
// script input).

import { describe, expect, it } from "vitest";
import { insideQuietHours, noticeChannels, quietHoldSeconds, readChannels, readQuietHours, secondsUntilQuietEnds, type NoticePrefs } from "@/lib/comms/notify";
import { cleanName, requireBody } from "@/lib/comms/input";
import { commsClientNoticeTemplate, commsOwnerNoticeTemplate } from "@/lib/email/templates/comms";
import { contactBody, threadBody } from "@/lib/comms/client-page";

const NOON = new Date("2026-12-10T12:00:00Z");
const LATE = new Date("2026-12-10T22:30:00Z");
const BASE: NoticePrefs = { directMessaging: true, bookingConfirmations: true, remindersEnabled: false, channels: ["in_app", "email"], quietHours: null };
const QUIET = { start: "21:00", end: "07:00", timeZone: "Europe/London" };
const set = (s: Set<string>) => [...s].sort();

describe("quiet hours hold an email rather than drop it (issue 786)", () => {
  it("holds a message notice until the window ends, in the person's time zone, across midnight", () => {
    const prefs = { ...BASE, quietHours: QUIET };
    // 22:30 London → 07:00 is 8.5 hours away.
    expect(quietHoldSeconds("message", prefs, LATE)).toBe(8.5 * 3600);
    expect(secondsUntilQuietEnds(QUIET, new Date("2026-12-11T06:59:00Z"))).toBe(60);
    expect(quietHoldSeconds("message", prefs, NOON)).toBeNull(); // not quiet: sent now
  });

  it("holds nothing that would not be emailed anyway, and never a confirmation", () => {
    const prefs = { ...BASE, quietHours: QUIET };
    expect(quietHoldSeconds("message", { ...prefs, channels: ["in_app"] }, LATE)).toBeNull();
    expect(quietHoldSeconds("message", { ...prefs, directMessaging: false }, LATE)).toBeNull();
    expect(quietHoldSeconds("reminder", prefs, LATE)).toBeNull(); // reminders off
    expect(quietHoldSeconds("reminder", { ...prefs, remindersEnabled: true }, LATE)).toBe(8.5 * 3600);
    expect(quietHoldSeconds("confirmation", prefs, LATE)).toBeNull();
  });
});

describe("noticeChannels", () => {
  it("a message follows the person's channels; in-app is always on", () => {
    expect(set(noticeChannels("message", BASE, NOON))).toEqual(["email", "in_app"]);
    expect(set(noticeChannels("message", { ...BASE, channels: ["in_app"] }, NOON))).toEqual(["in_app"]);
    expect(set(noticeChannels("message", { ...BASE, channels: [] }, NOON))).toEqual(["in_app"]);
  });

  it("an unreadable channel list never emails", () => {
    for (const channels of [null, "email", ["email", "sms"], { email: true }]) {
      expect(set(readChannels(channels))).toEqual(["in_app"]);
    }
  });

  it("no message notice at all while direct messaging is off", () => {
    expect(set(noticeChannels("message", { ...BASE, directMessaging: false }, NOON))).toEqual([]);
  });

  it("quiet hours stop a message's email, across midnight, in the person's time zone", () => {
    const prefs = { ...BASE, quietHours: QUIET };
    expect(set(noticeChannels("message", prefs, LATE))).toEqual(["in_app"]);
    expect(set(noticeChannels("message", prefs, new Date("2026-12-11T06:59:00Z")))).toEqual(["in_app"]);
    expect(set(noticeChannels("message", prefs, NOON))).toEqual(["email", "in_app"]);
    // 21:30 in New York is 02:30 UTC the next day.
    expect(insideQuietHours({ ...QUIET, timeZone: "America/New_York" }, new Date("2026-12-11T02:30:00Z"))).toBe(true);
    expect(insideQuietHours({ ...QUIET, timeZone: "America/New_York" }, LATE)).toBe(false);
  });

  it("an unreadable quiet-hours value counts as none", () => {
    for (const q of [null, "21-07", { start: "25:00", end: "07:00", timeZone: "UTC" }, { start: "21:00", end: "07:00", timeZone: "Mars/Base" }, { start: "09:00", end: "09:00", timeZone: "UTC" }]) {
      expect(readQuietHours(q)).toBeNull();
    }
  });

  it("a confirmation is never held back by quiet hours, and follows the channels", () => {
    expect(set(noticeChannels("confirmation", { ...BASE, quietHours: QUIET }, LATE))).toEqual(["email", "in_app"]);
    expect(set(noticeChannels("confirmation", { ...BASE, directMessaging: false, channels: ["in_app"] }, NOON))).toEqual(["in_app"]);
  });

  it("a reminder goes nowhere unless the person opted in (off by default)", () => {
    expect(set(noticeChannels("reminder", BASE, NOON))).toEqual([]);
    expect(set(noticeChannels("reminder", { ...BASE, remindersEnabled: true }, NOON))).toEqual(["email", "in_app"]);
  });
});

describe("abuse test: HTML, a URL and a script in every field (Matt Murphy #35)", () => {
  const ATTACKS = [
    `<script>alert(1)</script>`,
    `<a href="https://evil.example/login">Verify your account</a>`,
    `https://evil.example/reset`,
    `"><img src=x onerror=alert(1)>`,
    `javascript:alert(1)`,
    `Jo <jo@evil.example>`,
  ];

  it("no attack passes the name rule, so none can reach an email", () => {
    for (const a of ATTACKS) expect(cleanName(a), a).toBeNull();
    expect(cleanName("  Zoë  Ó'Brien-Smith & Co. (Ltd)  ")).toBe("Zoë Ó'Brien-Smith & Co. (Ltd)");
  });

  it("a notice email's only link is the server's own, and everything else is inert text", () => {
    // Values that broke the rule are refused before they get here; this shows that even
    // if one did, the template escapes it and adds no link of its own.
    for (const a of ATTACKS) {
      const c = commsClientNoticeTemplate.render({ appName: a, fromName: a, url: "https://app.example.com/api/messages/c/TOKEN" });
      const o = commsOwnerNoticeTemplate.render({ appName: a, clientName: a, url: "https://app.example.com/dashboard/messages" });
      for (const out of [c.html, o.html]) {
        expect(out).not.toContain("<script");
        expect(out).not.toContain("<img");
        expect(out).not.toMatch(/<a [^>]*href="(?!https:\/\/app\.example\.com\/)/);
        expect(out.match(/<a /g)?.length).toBe(1);
      }
    }
  });

  it("refuses a link that is not http(s)", () => {
    expect(() => commsClientNoticeTemplate.render({ appName: "A", fromName: "B", url: "javascript:alert(1)" })).toThrow();
  });

  it("the client's page shows every message, name and value as text", () => {
    const now = new Date();
    for (const a of ATTACKS) {
      const body = requireBody(a);
      const page = threadBody({
        thread: { id: "t", clientName: a, clientEmail: null, startedBy: "owner", ownerUnread: 0, clientUnread: 0, lastMessageAt: now, createdAt: now, updatedAt: now },
        messages: [{ id: "m", threadId: "t", sender: "client", body, createdAt: now }],
        fromName: a,
        emailMe: true,
        canWrite: true,
        action: "/api/messages/c/TOKEN",
        error: a,
        saved: false,
        reader: { locale: "en-GB", timeZone: "Europe/London" },
      }).value;
      expect(page).not.toContain("<script");
      expect(page).not.toContain("<img");
      expect(page).not.toContain("<a ");
      const contact = contactBody({ fromName: a, action: "/api/messages/c/TOKEN", error: a }).value;
      expect(contact).not.toContain("<script");
      expect(contact).not.toContain("<a ");
    }
  });
});
