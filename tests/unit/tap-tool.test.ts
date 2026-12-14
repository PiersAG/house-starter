// Tap to change (app-business-core issue 418): where the tool exists, which factory
// address it will open, and the words it hands over.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  INSTRUCTION_MAX,
  PICKS_MAX,
  checkReturnAddress,
  composeInstruction,
  describePart,
  kindOf,
  returnAddressFromHash,
  sendAddress,
  tapToolOn,
} from "@/lib/tap-tool";

describe("the tool exists only in test versions", () => {
  it("is on for a preview deployment", () => {
    expect(tapToolOn({ VERCEL_ENV: "preview" })).toBe(true);
  });

  it("is off in the live app, whatever else is set", () => {
    expect(tapToolOn({ VERCEL_ENV: "production" })).toBe(false);
    expect(tapToolOn({ VERCEL_ENV: "production", TAP_TOOL_LOCAL: "1" })).toBe(false);
    expect(tapToolOn({ VERCEL_ENV: "development" })).toBe(false);
  });

  it("is off on a local server unless the test switch asks for it", () => {
    expect(tapToolOn({})).toBe(false);
    expect(tapToolOn({ TAP_TOOL_LOCAL: "true" })).toBe(false);
    expect(tapToolOn({ TAP_TOOL_LOCAL: "1" })).toBe(true);
  });

  it("the layout mounts it only through that check, read at request time", () => {
    const layout = readFileSync(join(__dirname, "..", "..", "app", "layout.tsx"), "utf8");
    expect(layout).toMatch(/\{tapToolOn\(process\.env\) \? <TapToolLoader \/> : null\}/);
    expect(layout).toContain("await headers()");
  });

  it("the loader brings the tool in on demand, never in the first download", () => {
    const loader = readFileSync(join(__dirname, "..", "..", "components", "tap-tool", "TapToolLoader.tsx"), "utf8");
    expect(loader).toMatch(/dynamic\(\(\) => import\("\.\/TapTool"\), \{ ssr: false \}\)/);
  });
});

describe("the factory address it opens", () => {
  const good = "https://factory.example.com/iterate?app=k9coach";

  it("takes the dashboard's Iterate page for one app", () => {
    expect(checkReturnAddress(good)).toBe(good);
    expect(returnAddressFromHash(`#iterate=${encodeURIComponent(good)}`)).toBe(good);
  });

  it("drops anything else the link carried", () => {
    expect(checkReturnAddress("https://factory.example.com/iterate?app=k9coach&change=x&next=y#z")).toBe(good);
  });

  it("refuses an address that is not an Iterate page on a safe connection", () => {
    for (const bad of [
      "http://factory.example.com/iterate?app=k9coach",
      "https://factory.example.com/iterate/../api?app=k9coach",
      "https://factory.example.com/api/iterate?app=k9coach",
      "https://factory.example.com/iterate",
      "https://factory.example.com/iterate?app=%22%3E",
      "https://user:pw@factory.example.com/iterate?app=k9coach",
      "javascript:alert(1)//factory.example.com/iterate?app=k9coach",
      "/iterate?app=k9coach",
      "",
      null,
    ]) {
      expect(checkReturnAddress(bad), String(bad)).toBeNull();
    }
    expect(returnAddressFromHash("#other=1")).toBeNull();
    expect(returnAddressFromHash("")).toBeNull();
  });

  it("allows plain http only for this machine", () => {
    expect(checkReturnAddress("http://localhost:3000/iterate?app=k9coach")).toBe(
      "http://localhost:3000/iterate?app=k9coach",
    );
  });

  it("puts the words in the change box, cut to the box's limit", () => {
    const url = new URL(sendAddress(good, "make it bigger"));
    expect(url.pathname).toBe("/iterate");
    expect(url.searchParams.get("app")).toBe("k9coach");
    expect(url.searchParams.get("change")).toBe("make it bigger");
    const long = new URL(sendAddress(good, "x".repeat(INSTRUCTION_MAX + 50)));
    expect(long.searchParams.get("change")?.length).toBe(INSTRUCTION_MAX);
  });
});

describe("the words it hands over", () => {
  it("names each part in plain words", () => {
    expect(kindOf("BUTTON")).toBe("button");
    expect(kindOf("div", "button")).toBe("button");
    expect(kindOf("H2")).toBe("heading");
    expect(kindOf("a")).toBe("link");
    expect(kindOf("DIV")).toBe("section");
    expect(describePart("button", "  Book   a session ")).toBe("the button “Book a session”");
    expect(describePart("image", "")).toBe("an image");
    expect(describePart("section", "")).toBe("a section");
  });

  it("lists the page, each part, any text edit, then the owner's words", () => {
    const text = composeInstruction({
      path: "/dashboard",
      picks: [
        { description: "the button “Book”" },
        { description: "the heading “Welcome”", edit: { from: "Welcome", to: "Welcome back" } },
        { description: "the paragraph “Hi”", edit: { from: "Hi", to: "Hi" } },
      ],
      words: "  make the   button stand out ",
    });
    expect(text).toBe(
      [
        "On the page /dashboard:",
        "- the button “Book”",
        "- the heading “Welcome”: change its text from “Welcome” to “Welcome back”",
        "- the paragraph “Hi”",
        "make the button stand out",
      ].join("\n"),
    );
  });

  it("never goes past the change box's limit or the parts limit, and keeps the owner's words", () => {
    const picks = Array.from({ length: PICKS_MAX + 5 }, (_, i) => ({
      description: `the paragraph “${i}”`,
      edit: { from: "a".repeat(300), to: "b".repeat(300) },
    }));
    const words = "w".repeat(600);
    const text = composeInstruction({ path: "/", picks, words });
    expect(text.length).toBeLessThanOrEqual(INSTRUCTION_MAX);
    expect(text.endsWith(`\n${words}`)).toBe(true);
    expect(text).toMatch(/\n- and \d+ more parts\n/);
    const plain = picks.map((p) => ({ description: p.description }));
    const all = composeInstruction({ path: "/", picks: plain, words: "short" });
    expect(all.match(/^- the paragraph/gm)?.length).toBe(PICKS_MAX);
    expect(all.length).toBeLessThanOrEqual(INSTRUCTION_MAX);
    const huge = composeInstruction({ path: "/", picks: [], words: "w".repeat(INSTRUCTION_MAX + 10) });
    expect(huge.length).toBe(INSTRUCTION_MAX);
  });
});
