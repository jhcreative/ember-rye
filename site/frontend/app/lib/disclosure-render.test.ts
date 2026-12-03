import { describe, it, expect } from "vitest";

import { renderDisclosure } from "./disclosure-render";

describe("renderDisclosure (BLOCKS-09)", () => {
  it("is a native <details> with the body in the DOM, collapsed by default", () => {
    const html = renderDisclosure({ label: "On this page", bodyHtml: "<ul><li>x</li></ul>" });
    // Collapsed by default → NO `open` attribute, but the body is present in the markup
    // (legible to search — PQ-1), never conditionally omitted.
    expect(html).toContain("<details");
    expect(html).toContain("data-tlr-disclosure");
    expect(html).not.toContain(" open>");
    expect(html).toContain("<ul><li>x</li></ul>");
  });

  it("emits the `open` attribute when open=true", () => {
    const html = renderDisclosure({ label: "L", bodyHtml: "", open: true });
    expect(html).toContain("data-tlr-disclosure open>");
  });

  it("escapes the summary label (author text is never markup)", () => {
    const html = renderDisclosure({ label: '<script>x</script>', bodyHtml: "" });
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).not.toContain("<script>x</script>");
  });

  it("adds a per-block className hook and the shared decorative Pointer", () => {
    const html = renderDisclosure({ label: "L", bodyHtml: "", className: "tlr-toc" });
    expect(html).toContain('class="tlr-disclosure tlr-toc"');
    expect(html).toContain('class="tlr-disclosure-pointer"');
    expect(html).toContain('aria-hidden="true"');
  });
});
