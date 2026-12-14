// Tap to change (app-business-core issue 418): the preview-only tool that lets the
// owner tap parts of a page, edit their text in place and say what should
// change, then hands those words to the factory's "Type a change" box.
//
// WHERE IT EXISTS. Only on a preview deployment (VERCEL_ENV "preview"), read at
// request time by the root layout, so a preview build promoted to production
// stops showing it the moment it serves as production. Never in a live app.
// The local test server may switch it on with TAP_TOOL_LOCAL=1, and only when
// it is not deployed (no VERCEL_ENV), the same shape as the in-memory store's
// test switch.
//
// WHAT IT SENDS, AND HOW. Nothing is sent by the app. The tool only opens the
// factory dashboard's Iterate page with the words filled in (?change=); the
// owner still signs in there, reads the words and approves them, and the change
// is built through the dashboard's one checked path. The dashboard's address
// is never written in this public template: the dashboard puts it in the
// preview link's fragment (#iterate=…), which never reaches any server, and the
// tool keeps it for the tab. With no address, the words are copied instead.
// (CEO approval 14 Dec 2026, app-business-core issue 1496.)
//
// Everything below is plain functions with no DOM and no server import, so the
// rules are tested on their own (tests/unit/tap-tool.test.ts).

/** The dashboard's longest typed change (dashboard/lib/iteration/additions.mjs
 *  INSTRUCTION_MAX); longer words would be refused there. */
export const INSTRUCTION_MAX = 1000;

/** At most this many parts are listed in one change. */
export const PICKS_MAX = 10;

/** How much of a part's own text is quoted to name it. */
const SNIPPET_MAX = 60;

/** The fragment key the dashboard puts its address under. */
export const RETURN_KEY = "iterate";

/** Where the tool keeps the address for the tab (sessionStorage). */
export const RETURN_STORE = "tap-tool-return";

/** VERCEL_ENV and TAP_TOOL_LOCAL are read; the layout passes the server environment. */
export type TapEnv = Readonly<Record<string, string | undefined>>;

/** On a preview deployment only; or the local test server when asked. */
export function tapToolOn(env: TapEnv): boolean {
  const deployed = (env.VERCEL_ENV ?? "").trim();
  if (deployed) return deployed === "preview";
  return env.TAP_TOOL_LOCAL === "1";
}

/**
 * The factory's Iterate address, checked: https (plain http only for this
 * machine), no user name or password, the path /iterate and an app id. Anything
 * else is refused, so a crafted link cannot send the owner's words elsewhere
 * than an Iterate page. Returns the address without a fragment or a `change`.
 */
export function checkReturnAddress(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 500) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  if (url.username || url.password) return null;
  if (url.pathname !== "/iterate") return null;
  const app = url.searchParams.get("app") ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(app)) return null;
  const clean = new URL(`${url.origin}/iterate`);
  clean.searchParams.set("app", app);
  return clean.toString();
}

/** The address carried in a page's fragment (`#iterate=<address>`), checked. */
export function returnAddressFromHash(hash: string): string | null {
  const body = hash.startsWith("#") ? hash.slice(1) : hash;
  const value = new URLSearchParams(body).get(RETURN_KEY);
  return checkReturnAddress(value);
}

/** The dashboard address with the words filled in. */
export function sendAddress(base: string, instruction: string): string {
  const url = new URL(base);
  url.searchParams.set("change", instruction.slice(0, INSTRUCTION_MAX));
  return url.toString();
}

/** One line of text: spaces collapsed, cut to `max` with an ellipsis. */
export function snippet(text: string | null | undefined, max = SNIPPET_MAX): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** What a part is, in plain words, from its tag and role. */
export function kindOf(tag: string, role?: string | null): string {
  const r = (role ?? "").toLowerCase();
  if (r === "button") return "button";
  if (r === "link") return "link";
  if (r === "heading") return "heading";
  if (r === "img") return "image";
  if (r === "navigation") return "menu";
  if (r === "dialog") return "dialog";
  const t = tag.toLowerCase();
  if (t === "a") return "link";
  if (t === "button") return "button";
  if (/^h[1-6]$/.test(t)) return "heading";
  if (t === "img" || t === "svg" || t === "picture") return "image";
  if (t === "input" || t === "textarea" || t === "select") return "field";
  if (t === "label") return "label";
  if (t === "p") return "paragraph";
  if (t === "li") return "list item";
  if (t === "ul" || t === "ol") return "list";
  if (t === "nav") return "menu";
  if (t === "header") return "header";
  if (t === "footer") return "footer";
  if (t === "form") return "form";
  if (t === "table") return "table";
  if (t === "main") return "main area";
  return "section";
}

/** "the button “Book a session”", or "a section" / "an image" with no words. */
export function describePart(kind: string, name: string): string {
  const said = snippet(name);
  return said ? `the ${kind} “${said}”` : `${/^[aeiou]/i.test(kind) ? "an" : "a"} ${kind}`;
}

export type Pick = {
  /** describePart()'s words for the part. */
  description: string;
  /** Set when the owner edited the part's text in place. */
  edit?: { from: string; to: string };
};

/**
 * The words handed to the factory: the page, each part chosen (with any text
 * edit), then the owner's own words. Kept within INSTRUCTION_MAX: the parts'
 * quotes are shortened first, then parts left off ("and 2 more parts"), and
 * the owner's words are cut only when they alone would not fit.
 */
export function composeInstruction(input: { path: string; picks: Pick[]; words: string }): string {
  const words = input.words.replace(/\s+/g, " ").trim();
  const head = `On the page ${snippet(input.path, 120) || "/"}:`;
  const tail = words ? `\n${words}` : "";
  const line = (p: Pick, quote: number) =>
    p.edit && p.edit.to.trim() !== p.edit.from.trim()
      ? `- ${p.description}: change its text from “${snippet(p.edit.from, quote)}” to “${snippet(p.edit.to, quote)}”`
      : `- ${p.description}`;
  const picks = input.picks.slice(0, PICKS_MAX);
  for (const quote of [200, SNIPPET_MAX]) {
    const lines = picks.map((p) => line(p, quote));
    let body = head;
    let kept = 0;
    for (const l of lines) {
      const more = lines.length - kept - 1;
      const reserve = more > 0 ? `\n- and ${more} more parts`.length : 0;
      if (body.length + 1 + l.length + reserve + tail.length > INSTRUCTION_MAX) break;
      body += `\n${l}`;
      kept += 1;
    }
    if (kept === lines.length || quote === SNIPPET_MAX) {
      const left = lines.length - kept;
      if (left > 0) body += `\n- and ${left} more ${left === 1 ? "part" : "parts"}`;
      const text = body + tail;
      return text.length > INSTRUCTION_MAX ? `${text.slice(0, INSTRUCTION_MAX - 1)}…` : text;
    }
  }
  return head;
}
