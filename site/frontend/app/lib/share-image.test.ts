import { describe, expect, it } from "vitest";

import { shareImageState, sharePreviewUrl } from "./share-image";

const pick = (over: Partial<Parameters<typeof shareImageState>[0]>) =>
  shareImageState({ heroMediaId: null, chosenMediaId: null, cardMediaId: null, siteImage: true, ...over });

describe("shareImageState (BACKLOG-0487)", () => {
  it("names the hero first, as the share does", () => {
    const s = pick({ heroMediaId: "h", chosenMediaId: "c", cardMediaId: "c" });
    expect(s).toMatchObject({ source: "hero", mediaId: "h" });
    expect(s.note).toMatch(/not one chosen here/);
  });
  it("then the chosen image", () => {
    expect(pick({ chosenMediaId: "c", cardMediaId: "x" })).toMatchObject({ source: "chosen", mediaId: "c" });
  });
  it("says when an accident is what goes out", () => {
    const s = pick({ cardMediaId: "x" });
    expect(s).toMatchObject({ source: "first-image", mediaId: "x" });
    expect(s.note).toMatch(/first image/);
  });
  it("falls to the site's image last", () => {
    expect(pick({})).toMatchObject({ source: "site", mediaId: null });
  });
  it("claims no picture when the site has none", () => {
    expect(pick({ siteImage: false })).toMatchObject({ source: "none", mediaId: null });
  });
  it("won't name a saved picture that was just removed", () => {
    const s = pick({ cardMediaId: "stale", removedUnsaved: true });
    expect(s).toMatchObject({ source: "unsaved", mediaId: null });
    expect(s.note).toMatch(/^Save/);
  });
  it("names a remaining image over the unsaved removal", () => {
    expect(pick({ chosenMediaId: "c", removedUnsaved: true }).source).toBe("chosen");
  });
  it("reads as one short line with no dash (BACKLOG-0294, PQ-34)", () => {
    for (const s of [
      pick({ heroMediaId: "h" }),
      pick({ chosenMediaId: "c" }),
      pick({ cardMediaId: "x" }),
      pick({}),
      pick({ siteImage: false }),
      pick({ removedUnsaved: true }),
    ]) {
      expect(s.note).not.toMatch(/[\u2013\u2014]/);
      expect(s.note.length).toBeLessThanOrEqual(60);
    }
  });
});

describe("sharePreviewUrl", () => {
  it("asks for the crop that ships", () => {
    expect(sharePreviewUrl("abc", 0.2, 0.3)).toContain("ar=4x5");
  });
});
