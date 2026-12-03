import { describe, it, expect } from "vitest";

import { renderTagsBlock, type TagChip } from "./tags-block-render";

const chip = (over: Partial<TagChip> = {}): TagChip => ({
  slug: "web-design",
  name: "Web Design",
  count: 3,
  ...over,
});

describe("renderTagsBlock (BLOCKS-09)", () => {
  it("renders one <a> chip per tag, linking to the hub, with the published count", () => {
    const html = renderTagsBlock([chip(), chip({ slug: "seo", name: "SEO", count: 1 })]);
    expect(html).toContain('<nav class="tlr-tags-block" aria-label="Tags">');
    expect(html).toContain('<a class="tlr-tag-chip" href="/tag/web-design">');
    expect(html).toContain('<a class="tlr-tag-chip" href="/tag/seo">');
    expect(html).toContain('<span class="tlr-tag-chip-count">3</span>');
    // One DOM node per chip (PQ-15): exactly two anchors.
    expect(html.match(/<a class="tlr-tag-chip"/g)).toHaveLength(2);
  });

  it("is honest-empty (\"\") when the page has no tags", () => {
    expect(renderTagsBlock([])).toBe("");
  });

  it("renders the optional lead-in label", () => {
    const html = renderTagsBlock([chip()], "Tagged");
    expect(html).toContain('<span class="tlr-tags-block-label">Tagged</span>');
  });

  it("omits the label span when no label is set", () => {
    expect(renderTagsBlock([chip()])).not.toContain("tlr-tags-block-label");
  });

  it("escapes the tag name (author text is never markup)", () => {
    const html = renderTagsBlock([chip({ name: "<b>x</b>" })]);
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).not.toContain("<b>x</b>");
  });
});
