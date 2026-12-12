// The owner's calendar feed (app-business-core issue 371; booking spec A4): their confirmed
// bookings as an iCalendar file (RFC 5545) that Google, Outlook or Apple Calendar can subscribe
// to in one step. Read-only, app → calendar. Pure: the route gives it the bookings.
//
// Every time is written in UTC ("…Z"), so the calendar shows it on the owner's own clock.
// Text is escaped as RFC 5545 §3.3.11 says, and lines are folded at 75 octets (§3.1).

export interface FeedBooking {
  id: string;
  starts: number;
  ends: number;
  service: string;
  clientName: string;
  locationDetail: string | null;
  updatedAt: Date;
}

function stamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** RFC 5545 TEXT: backslash, semicolon, comma and newlines escaped. */
export function icsText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Fold a content line at 75 octets: each continuation starts with one space. */
function fold(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (size + n > (parts.length === 0 ? 75 : 74)) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += ch;
    size += n;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

export function calendarFeed(calendarName: string, host: string, items: FeedBooking[]): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//house-starter//booking//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsText(calendarName)}`,
  ];
  for (const b of items) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${b.id}@${host}`,
      `DTSTAMP:${stamp(b.updatedAt.getTime())}`,
      `DTSTART:${stamp(b.starts)}`,
      `DTEND:${stamp(b.ends)}`,
      `SUMMARY:${icsText(`${b.service} — ${b.clientName}`)}`,
    );
    if (b.locationDetail) lines.push(`LOCATION:${icsText(b.locationDetail)}`);
    lines.push("STATUS:CONFIRMED", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
