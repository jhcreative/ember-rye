// BACKLOG-0416 — an author-set Section anchor: stable when the heading text changes, reserved
// before any auto id, and absent → exactly the ids a page had before the field existed.

import { describe, expect, it } from "vitest";

import type { components } from "./api/types.gen";
import { collectHeadings } from "./heading-registry";
import { renderSection } from "./section-render";
import { renderToc } from "./toc-render";

type SectionBlock = components["schemas"]["SectionBlock"];

const h2 = (text: string) => ({ type: "h2" as const, inlines: text ? [{ text }] : [] });
const h3 = (text: string) => ({ type: "h3" as const, inlines: [{ text }] });
const p = (text: string) => ({ type: "p" as const, inlines: [{ type: "text" as const, text }] });

const section = (
  headline: string,
  anchor?: string,
  content: SectionBlock["content"] = [],
): SectionBlock => ({
  type: "section",
  keep_narrow: false,
  headline: h2(headline),
  content,
  ...(anchor ? { anchor } : {}),
});

const ids = (blocks: SectionBlock[]) => collectHeadings(blocks).headings.map((h) => h.id);

describe("author-set Section anchors (BACKLOG-0416)", () => {
  it("the anchor is the h2's id, whatever the heading says (AC-2)", () => {
    const before = [section("Preventing AI slop", "rockstar")];
    const after = [section("Keeping AI output on brand", "rockstar")];
    expect(ids(before)).toEqual(["rockstar"]);
    expect(ids(after)).toEqual(["rockstar"]);
    const { idsByBlock } = collectHeadings(after);
    expect(renderSection(after[0], idsByBlock.get(0))).toContain('<h2 id="rockstar"');
  });

  it("the TOC links the anchor (one source for both)", () => {
    const blocks = [section("What I believe", "pov"), section("Tailor")];
    const { headings } = collectHeadings(blocks);
    const hrefs = [...renderToc({ type: "toc" }, headings).matchAll(/href="#([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(hrefs).toEqual(["pov", "tailor"]);
  });

  it("no anchors → exactly the auto ids (AC-3, no live change)", () => {
    const blocks = [
      section("Overview", undefined, [h3("Details"), p("body")]),
      section("Pricing"),
      section("Pricing"),
    ];
    expect(ids(blocks)).toEqual(["overview", "details", "pricing", "pricing-2"]);
  });

  it("an auto id never takes an author's anchor; the auto id moves instead (AC-3)", () => {
    // The first section's heading slugs to "tailor", which the second section claimed.
    const blocks = [section("Tailor"), section("Owning the whole stack", "tailor")];
    expect(ids(blocks)).toEqual(["tailor-2", "tailor"]);
  });

  it("two Sections naming one anchor: the first keeps it, the second gets -2 (AC-4)", () => {
    const blocks = [section("One", "jhc"), section("Two", "jhc")];
    expect(ids(blocks)).toEqual(["jhc", "jhc-2"]);
  });

  it("an empty headline puts the anchor on the <section> wrapper (AC-2)", () => {
    const blocks = [section("", "standards", [p("body")])];
    const { headings, idsByBlock } = collectHeadings(blocks);
    expect(headings).toEqual([]);
    const html = renderSection(blocks[0], idsByBlock.get(0));
    expect(html).toMatch(/^<section class="tlr-section" id="standards">/);
    expect(html).not.toContain("<h2 id=");
  });

  it("a Section without an anchor renders no wrapper id", () => {
    const blocks = [section("Plain")];
    const { idsByBlock } = collectHeadings(blocks);
    expect(renderSection(blocks[0], idsByBlock.get(0))).toMatch(/^<section class="tlr-section">/);
  });
});
