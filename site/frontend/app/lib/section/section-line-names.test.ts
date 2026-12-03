import { describe, expect, it } from "vitest";

import { sectionLineNames } from "./section-line-names";

describe("sectionLineNames (BACKLOG-0252)", () => {
  it("two paragraphs in one section get distinct names — the second is nameable", () => {
    const names = sectionLineNames([{ type: "p" }, { type: "p" }]);
    expect(names.get("c0")).toBe("Section paragraph 1");
    expect(names.get("c1")).toBe("Section paragraph 2");
  });

  it("a lone line keeps its plain name (nothing that named one line changes)", () => {
    const names = sectionLineNames([{ type: "h3" }, { type: "p" }]);
    expect(names.get("c0")).toBe("Section subheading");
    expect(names.get("c1")).toBe("Section paragraph");
  });

  it("ordinals count within a kind, across interleaving and list items", () => {
    const names = sectionLineNames([
      { type: "p" },
      { type: "h3" },
      { type: "ul", items: [{}, {}] },
      { type: "cta" },
      { type: "p" },
    ]);
    expect([...names.entries()]).toEqual([
      ["c0", "Section paragraph 1"],
      ["c1", "Section subheading"],
      ["c2.i0", "List item 1"],
      ["c2.i1", "List item 2"],
      ["c4", "Section paragraph 2"],
    ]);
  });

  it("every name in a section is unique", () => {
    const names = [...sectionLineNames([
      { type: "p" }, { type: "p" }, { type: "p" }, { type: "h3" }, { type: "h3" },
    ]).values()];
    expect(new Set(names).size).toBe(names.length);
  });
});
