// What a person may type into messaging (app-business-core #402; Matt Murphy #35,
// "phishing e-mail from your domain"). A name is the one piece of free text that reaches
// an email (comms spec M3), so it is restricted to letters, numbers, spaces and
// . , ' & ( ) - — no "/", ":", "@", "<" or ">", so no address, link or markup can be
// carried by one. A message body is text only: it is never put into an email, and every
// page shows it escaped.

export const NAME_MAX = 80;
export const BODY_MAX = 4000;
const NAME_SHAPE = /^[\p{L}\p{M}\p{N} .,'&()-]+$/u;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
// Control characters other than tab and newline.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** A refusal a route answers with a plain sentence. */
export class CommsRefusal extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "CommsRefusal";
  }
}

export const NAME_RULE = "Names may use letters, numbers, spaces and . , ' & ( ) - only, up to 80 characters.";

/** A person's or business's name, or null when it breaks the rule. */
export function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim();
  if (name.length === 0 || name.length > NAME_MAX || !NAME_SHAPE.test(name)) return null;
  return name;
}

export function requireName(value: unknown, who = "the client's"): string {
  const name = cleanName(value);
  if (!name) throw new CommsRefusal(`Enter ${who} name. ${NAME_RULE}`, 400);
  return name;
}

/** An optional email address, lower-cased; null when empty. */
export function optionalEmail(value: unknown): string | null {
  if (value == null || value === "") return null;
  const email = typeof value === "string" ? value.trim() : "";
  if (email.length > 254 || !EMAIL.test(email)) {
    throw new CommsRefusal("Enter the email address in full, or leave it empty.", 400);
  }
  return email.toLowerCase();
}

/** A message's text: 1 to 4,000 characters, control characters removed. */
export function requireBody(value: unknown): string {
  const body = typeof value === "string" ? value.replace(CONTROL, "").replace(/\r\n?/g, "\n").trim() : "";
  if (body.length === 0) throw new CommsRefusal("Write a message first.", 400);
  if (body.length > BODY_MAX) throw new CommsRefusal(`A message can be up to ${BODY_MAX} characters.`, 400);
  return body;
}
