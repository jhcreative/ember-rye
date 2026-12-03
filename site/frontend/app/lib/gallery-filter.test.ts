import { describe, expect, it } from "vitest";

import { galleryShown } from "./gallery-filter";

// BACKLOG-0263 — a gallery added in this view is not hidden by "On this page".
describe("galleryShown", () => {
  const placed = new Set(["studio"]);
  const isPlaced = (n?: string) => !!n && placed.has(n);
  const openedWith = new Set(["studio", "archive"]);

  it("All shows everything", () => {
    expect(galleryShown("archive", "all", isPlaced, openedWith)).toBe(true);
  });
  it("On this page shows a placed gallery", () => {
    expect(galleryShown("studio", "page", isPlaced, openedWith)).toBe(true);
  });
  it("On this page hides a gallery the page doesn't use and the view opened with", () => {
    expect(galleryShown("archive", "page", isPlaced, openedWith)).toBe(false);
  });
  it("On this page shows a gallery just added with no name yet", () => {
    expect(galleryShown("", "page", isPlaced, openedWith)).toBe(true);
  });
  it("…and keeps showing it once the author names it", () => {
    expect(galleryShown("new-shots", "page", isPlaced, openedWith)).toBe(true);
  });
});
