// BACKLOG-0340 (c/d) — the callout's editor model: the bridge to the prose surface keeps only
// the kinds a callout admits, and an untitled callout is held back from the save (PQ-21).

import { describe, expect, it } from "vitest";

import {
  CALLOUT_OFFERS,
  calloutAsSection,
  emptyCalloutBlock,
  isCalloutComplete,
  sectionToCallout,
} from "./callout-block";
import { dropIncompleteOuterBlocks, heldBackReason } from "./section-model";

describe("callout editor model", () => {
  it("is born untitled with one empty paragraph, and held back until titled", () => {
    const c = emptyCalloutBlock();
    expect(c.content).toEqual([{ type: "p", inlines: [] }]);
    expect(isCalloutComplete(c)).toBe(false);
    expect(heldBackReason(c)).toMatch(/title/i);
    expect(dropIncompleteOuterBlocks([c])).toEqual([]);
    const titled = { ...c, title: "How to use your test results" };
    expect(heldBackReason(titled)).toBeNull();
    expect(dropIncompleteOuterBlocks([titled])).toEqual([titled]);
  });

  it("offers + Paragraph and + List only (Numbered is the list rail's switch)", () => {
    expect([...CALLOUT_OFFERS]).toEqual(["p", "ul"]);
  });

  it("the bridge round-trips p / ul / ol and drops anything a callout can't hold", () => {
    const c = {
      ...emptyCalloutBlock(),
      title: "T",
      content: [
        { type: "p" as const, inlines: [{ type: "text" as const, text: "x" }] },
        { type: "ol" as const, items: [{ type: "li" as const, inlines: [{ type: "text" as const, text: "1" }] }] },
      ],
    };
    const s = calloutAsSection(c);
    expect(s.headline?.inlines).toEqual([]);
    expect(sectionToCallout(c, s)).toEqual(c);
    const withExtras = { ...s, content: [...s.content!, { type: "h3" as const, inlines: [] }, { type: "cta" as const, label: "", href: null }] };
    expect(sectionToCallout(c, withExtras).content).toEqual(c.content);
  });
});

describe("callout — the editor mirrors the backend's 50-node body cap (0340 review)", () => {
  it("the bridge never hands back more than MAX_CALLOUT_NODES nodes", async () => {
    const { MAX_CALLOUT_NODES } = await import("./callout-block");
    expect(MAX_CALLOUT_NODES).toBe(50);
    const c = { ...emptyCalloutBlock(), title: "T" };
    const s = calloutAsSection(c);
    s.content = Array.from({ length: 55 }, () => ({ type: "p" as const, inlines: [{ type: "text" as const, text: "x" }] }));
    expect(sectionToCallout(c, s).content).toHaveLength(MAX_CALLOUT_NODES);
  });
});
