import { describe, expect, it } from "vitest";

import { ctaFrame } from "./cta-frame";

const ID = "8cc1eea4-ec23-4bf1-b967-ee3f62cd6396";

describe("ctaFrame (ADR-0085)", () => {
  it("renders nothing when there is nothing to frame", () => {
    // An empty box would take vertical space away from the control it exists to support —
    // the honest-empty rule every other block follows (PQ-5).
    expect(ctaFrame("", "", null, "tlr-cta")).toBe("");
    expect(ctaFrame("  ", "  ", null, "tlr-cta")).toBe("");
  });

  it("uses the HOST's class names, so a shared shape does not restyle a shipped surface", () => {
    // This pins the HELPER's rule — it takes the host's prefix and does not impose its own.
    // It does NOT describe what the signup block passes: since the fold into the shared panel
    // the block calls this with "tlr-cta", so a shipped page carries `tlr-cta-title` inside a
    // `section.tlr-signup`. The comment here used to read as if `tlr-signup-title` still
    // shipped, which is what kept an e2e spec pointed at markup that no longer exists
    // (BACKLOG-0119). The rule below is still the rule; the example is only an example.
    const html = ctaFrame("Join the list", "One a month.", null, "tlr-signup");
    expect(html).toContain('<h2 class="tlr-signup-title">Join the list</h2>');
    expect(html).toContain('<p class="tlr-signup-body">One a month.</p>');
  });

  it("escapes author copy — it is DOM text, never markup", () => {
    const html = ctaFrame("<script>alert(1)</script>", "a & b", null, "tlr-cta");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&amp;");
  });

  it("floats the image on the side the author chose, and asks for renditions", () => {
    const html = ctaFrame("T", "", { media_id: ID, alt: "A clinician", placement: "float-right" }, "tlr-cta");
    expect(html).toContain("tlr-cta-frame-img--right");
    expect(html).toContain(`/api/media/${ID}?w=300 300w`);
    expect(html).toContain(`/api/media/${ID}?w=600 600w`);
    // NEVER a crop param: an aspect outside CROP_ASPECTS silently serves an UNCROPPED
    // original, which is the fail-toward-the-largest-file shape BACKLOG-0082 exists to close.
    expect(html).not.toContain("ar=");
  });

  it("falls back to float-left rather than emitting a class with no rules behind it", () => {
    // BACKLOG-0081's lesson: an unknown modifier class looks fine in source and paints nothing.
    const html = ctaFrame("T", "", {
      media_id: ID,
      alt: "A clinician",
      placement: "sideways" as unknown as "float-left",
    }, "tlr-cta");
    expect(html).toContain("tlr-cta-frame-img--left");
    expect(html).not.toContain("tlr-cta-frame-img--sideways");
  });

  it("refuses an image with no alt rather than emitting an unlabelled one", () => {
    // The schema requires alt (ADR-0021, "no alt, no insert"); this is the render-side backstop.
    const html = ctaFrame("T", "", { media_id: ID, alt: "   " }, "tlr-cta");
    expect(html).not.toContain("<img");
    expect(html).toContain('<h2 class="tlr-cta-title">T</h2>');
  });

  it("renders an image-only frame — a picture can be the whole context", () => {
    const html = ctaFrame("", "", { media_id: ID, alt: "A clinician" }, "tlr-cta");
    expect(html).toContain("<img");
    expect(html).not.toContain("<h2");
  });

  it("puts the image FIRST, because it floats", () => {
    const html = ctaFrame("T", "D", { media_id: ID, alt: "A" }, "tlr-cta");
    expect(html.indexOf("<img")).toBeLessThan(html.indexOf("<h2"));
  });
});
