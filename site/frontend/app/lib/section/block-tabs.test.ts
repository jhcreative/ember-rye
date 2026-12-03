import { describe, expect, it } from "vitest";

import { BLOCK_CHOICES, BLOCK_TABS, offeredChoices, tabChoices } from "./block-choices";

// BACKLOG-0349 AC-3: PQ-27 walks this list now.
describe("the New Panel's tabs", () => {
  it("are Text, Media, Audience and Code, in John's order", () => {
    expect(BLOCK_TABS.map((t) => t.label)).toEqual(["Text", "Media", "Audience", "Code"]);
  });

  // John, 2026-11-23: "Move citations panel to Media, add Facts to Text." (BACKLOG-0506)
  it("put Facts in Text where Citations was, and Citations last in Media", () => {
    const types = (id: string) => BLOCK_TABS.find((t) => t.id === id)!.types;
    expect(types("text")).toEqual(["section", "table", "facts", "blockquote", "smallprint"]);
    expect(types("media")).toEqual(["image", "video", "media", "citations"]);
    const text = tabChoices(BLOCK_TABS.find((t) => t.id === "text")!, "author");
    expect(text.map((c) => c.label)).toEqual(["Section", "Table", "Facts", "Blockquote", "Small print"]);
  });

  it("offer no more than five choices each", () => {
    for (const tab of BLOCK_TABS) {
      expect(tab.types.length, tab.label).toBeLessThanOrEqual(5);
    }
  });

  it("hold every offered choice exactly once", () => {
    const listed = BLOCK_TABS.flatMap((t) => t.types);
    expect(new Set(listed).size).toBe(listed.length);
    for (const choice of BLOCK_CHOICES) {
      expect(listed, choice.label).toContain(choice.type);
    }
  });

  it("name only choices that exist", () => {
    const known = new Set(BLOCK_CHOICES.map((c) => c.type));
    for (const type of BLOCK_TABS.flatMap((t) => t.types)) expect(known, type).toContain(type);
  });

  it("no longer offer Callout", () => {
    expect(offeredChoices.map((c) => c.type)).not.toContain("callout");
  });

  it("show an author Code sample, and an editor both", () => {
    const code = BLOCK_TABS.find((t) => t.id === "code")!;
    expect(tabChoices(code, "author").map((c) => c.type)).toEqual(["code_sample"]);
    expect(tabChoices(code, "editor").map((c) => c.type)).toEqual(["code", "code_sample"]);
  });

  it("keep an editor's blocks when the role read failed: the server still refuses", () => {
    const code = BLOCK_TABS.find((t) => t.id === "code")!;
    expect(tabChoices(code, null).map((c) => c.type)).toEqual(["code", "code_sample"]);
  });
});
