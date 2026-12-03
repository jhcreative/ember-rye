import { describe, expect, it } from "vitest";

import { renderSmallprint } from "./smallprint-render";
import type { components } from "./api/types.gen";

type SmallprintBlock = components["schemas"]["SmallprintBlock"];

const small = (inlines: SmallprintBlock["inlines"], marker: string | null = null): SmallprintBlock => ({
  type: "smallprint",
  inlines,
  marker,
});
const text = (t: string, over: Record<string, unknown> = {}) => ({ type: "text" as const, text: t, ...over });

describe("renderSmallprint (BACKLOG-0414)", () => {
  it("is one <p class=tlr-smallprint> of the paragraph's runs; the marker is never rendered", () => {
    const html = renderSmallprint(
      small([text("Not advice. ", { marks: ["em"] }), text("Terms", { href: "/terms" })], "podcast-disclaimer"),
    );
    expect(html).toBe('<p class="tlr-smallprint"><em>Not advice. </em><a class="tlr-prose-link" href="/terms">Terms</a></p>');
    expect(html).not.toContain("podcast-disclaimer");
  });

  it("escapes author text and refuses an unsafe link, through the paragraph's emitter", () => {
    const html = renderSmallprint(
      small([text("<script>x</script> & "), text("bad", { href: "javascript:alert(1)" })]),
    );
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt; &amp; ");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("javascript:");
  });

  it("numbers a cite from the page's one map", () => {
    const html = renderSmallprint(
      small([text("See the label"), { type: "cite", cite_id: "ref-1" }]),
      new Map([["ref-1", 3]]),
      new Set(),
    );
    expect(html).toContain('<a href="#cite-ref-1">[3]</a>');
  });

  it("is honest-empty when it says nothing (PQ-5)", () => {
    expect(renderSmallprint(small([]))).toBe("");
    expect(renderSmallprint(small([text("  ")]))).toBe("");
    expect(renderSmallprint(small([{ type: "cite", cite_id: "ref-1" }]))).toBe("");
  });
});
