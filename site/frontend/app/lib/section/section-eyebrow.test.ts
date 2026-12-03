import { describe, expect, it } from "vitest";

import { renderSection } from "../section-render";
import type { components } from "../api/types.gen";
import { sectionEyebrowKey, withSectionEyebrow, SECTION_EYEBROW_MAX } from "./section-eyebrow";
import { coerceSectionBlocks } from "./section-model";

// BACKLOG-0421 — the Section eyebrow: kept by the editor's normalize (absent when blank, T-1),
// set by the field (stripped), rendered as escaped text in a <p> immediately before the h2.

type SectionBlock = components["schemas"]["SectionBlock"];

const section = (over: Partial<SectionBlock> = {}): SectionBlock => ({
  type: "section",
  headline: { type: "h2", inlines: [{ text: "Rockstar Blends" }] },
  content: [{ type: "p", inlines: [{ type: "text", text: "Body", marks: [] }] }],
  keep_narrow: false,
  ...over,
});

describe("the eyebrow key (normalize and field)", () => {
  it("keeps text, stripped and capped like the schema", () => {
    expect(sectionEyebrowKey("  Case study  ")).toEqual({ eyebrow: "Case study" });
    expect(sectionEyebrowKey("a".repeat(90))).toEqual({ eyebrow: "a".repeat(SECTION_EYEBROW_MAX) });
  });

  it.each([undefined, null, "", "   ", 3])("drops %j — no key at all", (v) => {
    expect(sectionEyebrowKey(v)).toEqual({});
  });

  it("the field sets it and a blank draft removes the key", () => {
    const set = withSectionEyebrow(section(), " Case study ");
    expect(set.eyebrow).toBe("Case study");
    expect("eyebrow" in withSectionEyebrow(set, "  ")).toBe(false);
  });

  it("normalize threads it through, and leaves a Section without one byte-for-byte keyless", () => {
    const [kept, none] = coerceSectionBlocks([
      section({ eyebrow: "Case study" }),
      section({ eyebrow: "  " }),
    ]);
    expect(kept.eyebrow).toBe("Case study");
    expect("eyebrow" in none).toBe(false);
  });
});

describe("the eyebrow renders before the h2, as escaped text", () => {
  it("immediately before the headline, in its own class, not a heading", () => {
    const html = renderSection(section({ eyebrow: "Case study · 2024" }));
    expect(html).toContain(
      '<section class="tlr-section"><div class="tlr-section-eyebrow">Case study · 2024</div><h2>Rockstar Blends</h2>',
    );
  });

  it("escapes markup", () => {
    const html = renderSection(section({ eyebrow: '<img src=x onerror="alert(1)">' }));
    expect(html).toContain(
      '<div class="tlr-section-eyebrow">&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</div>',
    );
    expect(html).not.toContain("<img");
  });

  it("renders nothing when blank or absent", () => {
    expect(renderSection(section({ eyebrow: "   " }))).not.toContain("tlr-section-eyebrow");
    expect(renderSection(section())).not.toContain("tlr-section-eyebrow");
  });

  it("still leads a Section whose headline is empty", () => {
    const html = renderSection(section({ eyebrow: "Context", headline: { type: "h2", inlines: [] } }));
    expect(html).toContain('<section class="tlr-section"><div class="tlr-section-eyebrow">Context</div><p>Body</p>');
  });

  it("is never a Section's first paragraph, so site CSS keyed on p:first-of-type is unchanged", () => {
    const html = renderSection(section({ eyebrow: "Context" }));
    const firstP = html.indexOf("<p");
    expect(html.slice(firstP)).toMatch(/^<p>Body<\/p>/);
    expect(html.indexOf("tlr-section-eyebrow")).toBeLessThan(firstP);
  });
});
