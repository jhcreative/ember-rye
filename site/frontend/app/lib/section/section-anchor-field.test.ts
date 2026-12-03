/**
 * BACKLOG-0425 — the Anchor field's rule: what it says about a draft, and what it puts on the
 * Section. The backend (schemas/section_anchor.py) stays the authority; these mirror it so a
 * draft the API would refuse is never sent (PQ-21).
 */
import { describe, expect, it } from "vitest";

import { sectionAnchorError, withSectionAnchor } from "./section-anchor";
import { coerceSectionBlocks } from "./section-model";

describe("sectionAnchorError", () => {
  it("empty is valid: it means no anchor", () => {
    expect(sectionAnchorError("")).toBeUndefined();
  });

  it.each(["pov", "ai-governance", "a", "x1-2", "a".repeat(60)])("%s may be saved", (v) => {
    expect(sectionAnchorError(v)).toBeUndefined();
  });

  it.each(["POV", "1st", "-pov", "has space", "under_score", "é", "a".repeat(61)])(
    "%s breaks the format, and the message says it was not saved",
    (v) => {
      expect(sectionAnchorError(v)).toBe(
        "Lowercase letters, digits and hyphens, starting with a letter. Not saved.",
      );
    },
  );

  it("the reserved prefix gets the backend's own reason", () => {
    expect(sectionAnchorError("tlr-main")).toBe(
      "An anchor may not start with 'tlr-' (reserved for the page's own ids). Not saved.",
    );
  });
});

describe("withSectionAnchor", () => {
  type Draft = { type: string; headline: { type: "h2"; inlines: [] }; anchor?: string | null };
  const section: Draft = { type: "section", headline: { type: "h2", inlines: [] } };

  it("sets the anchor, and the save boundary's normalize keeps it", () => {
    const next = withSectionAnchor({ ...section }, "pov");
    expect(next.anchor).toBe("pov");
    expect((coerceSectionBlocks([next])[0] as { anchor?: string }).anchor).toBe("pov");
  });

  it("an empty draft removes the key: no anchor is stored (0416 T-1)", () => {
    const next = withSectionAnchor({ ...section, anchor: "pov" }, "");
    expect("anchor" in next).toBe(false);
  });

  it("never mutates the block it was handed", () => {
    const before: Draft = { ...section, anchor: "pov" };
    withSectionAnchor(before, "");
    expect(before.anchor).toBe("pov");
  });
});
