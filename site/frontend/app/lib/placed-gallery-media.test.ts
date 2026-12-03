import { describe, expect, it } from "vitest";

import { mediaIdsInGalleries } from "./placed-gallery-media";

const gallery = (name: string, ...mediaIds: (string | null)[]) => ({
  name,
  items: mediaIds.map((media_id) => ({ media_id })),
});

describe("mediaIdsInGalleries", () => {
  it("returns the media of a named gallery, in item order", () => {
    const ids = mediaIdsInGalleries([gallery("studio", "a", "b")], ["studio"]);
    expect(ids).toEqual(["a", "b"]);
  });

  it("ignores galleries that were not named", () => {
    const ids = mediaIdsInGalleries([gallery("studio", "a"), gallery("other", "z")], ["studio"]);
    expect(ids).toEqual(["a"]);
  });

  it("collapses an image used by two named galleries", () => {
    const ids = mediaIdsInGalleries([gallery("one", "a"), gallery("two", "a", "b")], ["one", "two"]);
    expect(ids).toEqual(["a", "b"]);
  });

  // A module's stored name and the live form can legitimately disagree for a moment —
  // an author renaming a gallery leaves the module's pointer dangling mid-edit. Showing
  // nothing extra is right; throwing in the Images tab is not.
  it("returns nothing for a name no binding matches", () => {
    expect(mediaIdsInGalleries([gallery("studio", "a")], ["renamed"])).toEqual([]);
  });

  it("skips items with no image chosen yet (PQ-21 — incomplete is not yet on the page)", () => {
    expect(mediaIdsInGalleries([gallery("studio", "a", "", null)], ["studio"])).toEqual(["a"]);
  });

  it("returns nothing when either side is empty", () => {
    expect(mediaIdsInGalleries([], ["studio"])).toEqual([]);
    expect(mediaIdsInGalleries([gallery("studio", "a")], [])).toEqual([]);
    expect(mediaIdsInGalleries(null, null)).toEqual([]);
  });
});
