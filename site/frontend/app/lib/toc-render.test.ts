import { describe, it, expect } from "vitest";

import { collectHeadings } from "./heading-registry";
import { renderToc } from "./toc-render";
import { renderSection } from "./section-render";
import type { components } from "./api/types.gen";

type SectionBlock = components["schemas"]["SectionBlock"];
type TableOfContentsBlock = components["schemas"]["TableOfContentsBlock"];

const h2 = (text: string) => ({ type: "h2" as const, inlines: text ? [{ text }] : [] });
const h3 = (text: string) => ({ type: "h3" as const, inlines: [{ text }] });
const p = (text: string) => ({ type: "p" as const, inlines: [{ type: "text" as const, text }] });

const section = (headline: string, content: SectionBlock["content"] = []): SectionBlock => ({
  type: "section", keep_narrow: false,
  headline: h2(headline),
  content,
});

const toc: TableOfContentsBlock = { type: "toc" };

describe("TOC ↔ section anchor parity (BLOCKS-09)", () => {
  it("every TOC href resolves to an id stamped on a heading (single source)", () => {
    const blocks = [
      section("Overview", [h3("Details"), p("body")]),
      toc,
      section("Pricing"),
    ];
    const { headings, idsByBlock } = collectHeadings(blocks);
    const tocHtml = renderToc(toc, headings);

    // Collect the hrefs the TOC emits and the ids the sections stamp.
    const hrefs = [...tocHtml.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
    const ids: string[] = [];
    blocks.forEach((b, i) => {
      if (b.type !== "section") return;
      const html = renderSection(b as SectionBlock, idsByBlock.get(i));
      for (const m of html.matchAll(/id="([^"]+)"/g)) ids.push(m[1]);
    });

    expect(hrefs).toEqual(["overview", "details", "pricing"]);
    // Parity: every TOC target exists as a stamped id.
    for (const href of hrefs) expect(ids).toContain(href);
  });

  it("dedupes colliding headings deterministically (-2, -3)", () => {
    const blocks = [section("Pricing"), section("Pricing"), section("Pricing")];
    const { headings } = collectHeadings(blocks);
    expect(headings.map((h) => h.id)).toEqual(["pricing", "pricing-2", "pricing-3"]);
  });

  it("skips an empty headline — no id, no TOC entry", () => {
    const blocks = [section("", [p("just body")]), section("Real")];
    const { headings, idsByBlock } = collectHeadings(blocks);
    expect(headings.map((h) => h.text)).toEqual(["Real"]);
    // The empty-headline section stamps no id on its <h2>.
    expect(renderSection(blocks[0] as SectionBlock, idsByBlock.get(0))).not.toContain("id=");
  });

  it("is honest-empty when the page has no headings", () => {
    expect(renderToc(toc, [])).toBe("");
  });
});
