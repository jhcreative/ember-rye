import { describe, expect, it } from "vitest";

import { ZOOM_TRIGGER_ACTION, zoomTriggerLabel } from "./gallery-zoom-label";

describe("zoomTriggerLabel (BACKLOG-0318)", () => {
  it("leads with the visible caption, then the action", () => {
    expect(zoomTriggerLabel("At the booth", "a person", 1, 3)).toBe(
      `At the booth, ${ZOOM_TRIGGER_ACTION}`,
    );
  });

  it("falls back to the alt, then the ordinal", () => {
    expect(zoomTriggerLabel("  ", "a person", 1, 3)).toBe(`a person, ${ZOOM_TRIGGER_ACTION}`);
    expect(zoomTriggerLabel("", "", 2, 3)).toBe(`Image 2 of 3, ${ZOOM_TRIGGER_ACTION}`);
  });
});
