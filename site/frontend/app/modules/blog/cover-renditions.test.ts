import { describe, expect, it } from "vitest";

import { coverSrcSet } from "./cover-renditions";

const ID = "abc";
const r = (w: number) => `/api/media/${ID}?w=${w} ${w}w`;

describe("coverSrcSet (BACKLOG-0504)", () => {
  it("a source wider than the top rung offers every rendition the library makes, 1600w included", () => {
    expect(coverSrcSet(ID, 2400)).toBe(
      [r(400), r(600), r(900), r(1600)].join(", "),
    );
    expect(coverSrcSet(ID, 1600)).toBe(
      [r(400), r(600), r(900), r(1600)].join(", "),
    );
  });

  it("never past its own pixels: rungs wider than the source go, the original joins at its width", () => {
    expect(coverSrcSet(ID, 1200)).toBe(
      [r(400), r(600), r(900), `/api/media/${ID} 1200w`].join(", "),
    );
    expect(coverSrcSet(ID, 900)).toBe([r(400), r(600), r(900)].join(", "));
    expect(coverSrcSet(ID, 320)).toBe(`/api/media/${ID} 320w`);
  });

  it("an unknown source width keeps exactly the pair the cover had (400w, 900w)", () => {
    expect(coverSrcSet(ID, null)).toBe([r(400), r(900)].join(", "));
  });

  it("the 1x fold's candidate is unchanged: 400w is still the smallest offered", () => {
    expect(coverSrcSet(ID, 2000).split(", ")[0]).toBe(r(400));
  });
});
