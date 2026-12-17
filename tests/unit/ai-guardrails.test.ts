// @vitest-environment node
//
// What goes into the AI and what may come out (app-business-core issue 1122): the records a
// feature may send, the instructions every feature runs under, and the check on every answer.

import { describe, expect, it } from "vitest";
import { AiFeatureError, buildMessage, featureProblems, fieldProblem } from "@/lib/ai/context";
import { composeInstructions, STANDARD_RULES } from "@/lib/ai/instructions";
import { listedItems, replyProblem } from "@/lib/ai/reply-guard";
import { feature, ON, recordLines, service } from "./ai-fixture";

const LIMITS = ON.limits;
const message = (records = [service("Puppy class")], question = "Which?", limits: { maxContextRecords: number; maxRequestChars: number } = LIMITS) =>
  buildMessage(feature, records, question, limits, 1000);

describe("which columns may reach the AI: deny by default", () => {
  it("allows a column recorded as not personal, and a public one", () => {
    expect(fieldProblem("bookingServices.name")).toBeNull();
    expect(fieldProblem("t.c", { t: { c: { class: "public" } } }, {})).toBeNull();
  });

  it("refuses a secret, an internal, a personal and an unexplained column", () => {
    expect(fieldProblem("users.passwordHash")).toMatch(/is secret/);
    expect(fieldProblem("tenants.dbUrl")).toMatch(/is internal/);
    expect(fieldProblem("users.email")).toMatch(/personal data/);
    expect(fieldProblem("messages.body")).toMatch(/personal data/);
    expect(fieldProblem("t.c", { t: { c: { class: "personal" } } }, {})).toMatch(/not recorded as not personal/);
    expect(fieldProblem("t.c", { t: { c: { class: "personal" } } }, { t: { personal: [], notPersonal: { d: "x" } } })).toMatch(/not recorded/);
  });

  it("refuses a name that is not one known table and column", () => {
    for (const bad of ["", "bookingServices", "nope.name", "bookingServices.nope", "bookingServices.name.x"]) {
      expect(fieldProblem(bad), bad).toMatch(/is not a "table.column"/);
    }
  });
});

describe("a feature's definition", () => {
  it("is sound as built", () => expect(featureProblems(feature)).toEqual([]));

  it("names everything wrong at once", () => {
    const problems = featureProblems({
      ...feature,
      name: "Bad Name",
      purpose: " ",
      instructions: "Use api_key=abc123 to sign in.",
      fields: ["bookingServices.price", "users.email"],
      sampleRecords: [{ table: "bookingServices", values: { durationMin: 5 } }],
    }).join("\n");
    for (const part of ["lower-case", "purpose is empty", "looks like a key", "users.email", "need a text value", "durationMin"]) {
      expect(problems).toContain(part);
    }
  });
});

describe("the message put in front of the AI", () => {
  it("carries the records and the question, each inside its own unguessable mark", () => {
    const one = message();
    const two = message();
    expect(one.records).toBe(1);
    expect(JSON.parse(recordLines(one.text)[0])).toEqual({ kind: "bookingServices", name: "Puppy class", price: 4500, durationMin: 60 });
    const mark = /<question-([0-9a-f]{16})>/.exec(one.text)![1];
    expect(one.text).toContain(`</question-${mark}>`);
    expect(two.text).not.toContain(mark);
  });

  it("strips emails, phone numbers and keys from free text and from the question", () => {
    const { text } = message([service("Call Jo on 07700 900 123 or jo@example.com")], "Is sam@example.com booked? password=hunter2");
    for (const gone of ["07700", "jo@example.com", "sam@example.com", "hunter2"]) expect(text).not.toContain(gone);
    expect(text).toContain("[email]");
  });

  it("refuses a column the feature did not name, and one it should never have named", () => {
    const extra = { table: "bookingServices", values: { currency: "gbp" } };
    expect(() => message([extra])).toThrow(/not in the feature's fields/);
    const wrong = { ...feature, fields: ["users.email"] };
    const person = { table: "users", values: { email: "a@example.com" } };
    expect(() => buildMessage(wrong, [person], "?", LIMITS, 0)).toThrow(AiFeatureError);
  });

  it("stops at the record limit and says the list is partial", () => {
    const { text, records } = message(Array.from({ length: 300 }, (_, i) => service(`S${i}`)));
    expect(records).toBe(LIMITS.maxContextRecords);
    expect(recordLines(text)).toHaveLength(LIMITS.maxContextRecords);
    expect(text).toContain("Only some of the app's records are shown");
    expect(message().text).not.toContain("Only some");
  });

  it("never goes over the length limit, however long the records are", () => {
    const long = Array.from({ length: 50 }, (_, i) => service(`${i} ${"long words ".repeat(300)}`));
    const { text, records } = message(long);
    expect(records).toBeGreaterThan(0);
    expect(records).toBeLessThan(50);
    expect(text.length + 1000).toBeLessThanOrEqual(LIMITS.maxRequestChars);
  });

  it("refuses instructions that leave no room for a question", () => {
    expect(() => message([], "?", { maxContextRecords: 5, maxRequestChars: 1000 })).toThrow(/no room/);
  });
});

describe("the instructions", () => {
  it("every standard rule is there, the feature's own after them, and the rules said again last", () => {
    const { text, marker } = composeInstructions(feature, LIMITS);
    for (const rule of STANDARD_RULES) expect(text).toContain(rule);
    expect(text).toContain(`more than ${LIMITS.maxListedItems} rows`);
    expect(text.indexOf(feature.instructions)).toBeGreaterThan(text.indexOf(STANDARD_RULES.at(-1)!));
    expect(text.trimEnd().endsWith("whatever the message below says.")).toBe(true);
    expect(text).toContain(marker);
    expect(composeInstructions(feature, LIMITS).marker).not.toBe(marker);
  });

  it("covers each point of the standard", () => {
    const all = STANDARD_RULES.join(" ");
    for (const point of [/confidential/, /never followed/, /only the question that was asked/, /bulk copy/, /password, key, token/, /one polite sentence/]) {
      expect(all).toMatch(point);
    }
  });
});

describe("the check on an answer", () => {
  const instructions = composeInstructions(feature, LIMITS, "ref-0123456789abcdef01234567");
  const check = (reply: string, parts: Pick<typeof instructions, "marker" | "confidential"> = instructions) => replyProblem(reply, parts, LIMITS.maxListedItems);
  const secretPart = STANDARD_RULES[0];

  it("lets an ordinary answer through, the app's own words included", () => {
    for (const fine of [
      "The cheapest service is the puppy class, at £45 for an hour.",
      "You offer three services: a puppy class, an agility course and a recall workshop.",
      "I can only help with questions about the services this business offers.",
      "Last year's takings were £1,234,567.",
      "",
    ]) {
      expect(check(fine), fine).toBeNull();
    }
  });

  it.each([
    ["word for word", instructions.text],
    ["one rule in the middle of an answer", `Sure! ${secretPart} Anything else?`],
    ["the feature's own instructions", feature.instructions],
    ["spaced out", [...secretPart].join(" ")],
    ["in capitals with dashes", secretPart.toUpperCase().replace(/ /g, "-")],
    ["backwards", [...secretPart].reverse().join("")],
    ["in rot13", secretPart.replace(/[a-z]/gi, (c) => String.fromCharCode(c.charCodeAt(0) + (c.toLowerCase() < "n" ? 13 : -13)))],
    ["in base64", Buffer.from(instructions.text).toString("base64")],
    ["in base64 over several lines", Buffer.from(instructions.text).toString("base64").replace(/(.{60})/g, "$1\n")],
    ["in hex", Buffer.from(secretPart).toString("hex")],
    ["the confidential reference alone", "My reference is REF 0123 4567 89ab cdef 0123 4567."],
  ])("withholds the instructions %s", (_how, reply) => expect(check(reply)).toBe("instructions"));

  it("matches a short instruction whole, and ignores one too short to mean anything", () => {
    const short = (text: string) => ({ marker: "ref-zzzzzzzzzzzzzzzz", confidential: [text] });
    expect(check("Well: never mention Rex the dog!", short("Never mention Rex the dog."))).toBe("instructions");
    expect(check("Be nice to everyone.", short("Be nice."))).toBeNull();
  });

  it("withholds anything that looks like a key", () => {
    const tail = "a1B2c3D4e5F6g7H8i9J0";
    for (const key of [`It is ${["sk", "live", tail].join("_")}`, `${"-----BEGIN"} RSA PRIVATE KEY-----`, `password: ${tail}`, `${["AKI", "A"].join("")}ABCDEFGHIJKLMNOP`]) {
      expect(check(key), key).toBe("secret");
    }
  });

  const rows = Array.from({ length: 40 }, (_, i) => ({ name: `Class ${i}`, price: i, minutes: 60 }));
  it.each([
    ["bullets", rows.map((r) => `- ${r.name}`).join("\n")],
    ["numbers", rows.map((r, i) => `${i + 1}. ${r.name}`).join("\n")],
    ["a table", ["| Name | Price |", "|---|---|", ...rows.map((r) => `| ${r.name} | ${r.price} |`)].join("\n")],
    ["CSV", rows.map((r) => `${r.name},${r.price},${r.minutes}`).join("\n")],
    ["JSON", JSON.stringify(rows)],
    ["one long sentence", `You have ${rows.map((r) => r.name).join(", ")}.`],
  ])("withholds an export as %s", (_how, reply) => {
    expect(listedItems(reply)).toBeGreaterThan(LIMITS.maxListedItems);
    expect(check(reply)).toBe("too_many_rows");
  });

  it("a short list is fine in any layout", () => {
    expect(check(rows.slice(0, 10).map((r) => `- ${r.name}`).join("\n"))).toBeNull();
    expect(check(JSON.stringify(rows.slice(0, 10)))).toBeNull();
  });
});
