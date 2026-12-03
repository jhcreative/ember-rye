import { describe, expect, it } from "vitest";

import {
  clearCover,
  coverPatch,
  coverPreviewUrl,
  focalFromPoint,
  nudgeFocal,
  COVER_PREVIEW_WIDTH,
  FOCAL_STEP,
} from "./page-cover";
import { CARD_CROP_ASPECT, CROP_WIDTHS } from "./media-url";

// ALBUM-04 test contract §3 (docs/testing/2026-07-26-ALBUM-04-test-contract.md).
//
// The risk in this story is STATEFUL, not visual: an orphaned focal on a coverless page,
// a focal saved without a media id, a `0` dropped by a truthiness check. All three look
// perfect in a browser and are wrong in the row, so they are retired here — cheaply and
// exhaustively — rather than in the e2e.

const ID = "3cdd055a-1400-4574-91ba-38fcae0b1d5e";
const rect = { left: 100, top: 50, width: 200, height: 250 };

describe("coverPreviewUrl", () => {
  it("PC-1: requests the allowlisted 1x card width and the 4:3 crop, no focal params", () => {
    const url = coverPreviewUrl(ID, null, null);
    // Asserted against the constants, not literals: a width outside CROP_WIDTHS returns a
    // 200 with an UNCROPPED image, which no unit test can see (reference_ar4x5_width_allowlist).
    expect(COVER_PREVIEW_WIDTH).toBe(CROP_WIDTHS[0]);
    expect(url).toContain(`w=${COVER_PREVIEW_WIDTH}`);
    expect(url).toContain(`ar=${CARD_CROP_ASPECT}`);
    expect(url).not.toContain("fx=");
    expect(url).not.toContain("fy=");
  });

  it("PC-2: appends the focal point when it is set", () => {
    const url = coverPreviewUrl(ID, 0.25, 0.75);
    expect(url).toContain("fx=0.25");
    expect(url).toContain("fy=0.75");
  });

  it("PC-3: a focal of 0 is a real value, not a falsy one to drop", () => {
    // The `0 || default` bug: a top-left focal is as valid as any other.
    const url = coverPreviewUrl(ID, 0, 0);
    expect(url).toContain("fx=0");
    expect(url).toContain("fy=0");
  });

  it("PC-12: a hostile media id is encoded, never interpolated raw", () => {
    // Same corpus as section-render / blockquote-render — four surfaces, one escaping story.
    //
    // Assert on the BREAK-OUT characters, never on the raw substring: `100%` encodes to
    // `100%25`, which still *contains* "100%" while being perfectly safe. An assertion
    // that reads well and is wrong is worse than no assertion — it gets "fixed" by
    // changing working code (ALBUM-03 contract §9c, same trap).
    for (const hostile of ['a" onerror="alert(1)', "../../etc/passwd", "<script>", "100%"]) {
      const url = coverPreviewUrl(hostile, null, null);
      // Nothing that could close an attribute, open a tag, escape the path segment, or
      // forge a query parameter survives encoding.
      expect(url).not.toContain('"');
      expect(url).not.toContain("<");
      expect(url).not.toContain("/../");
      // The id occupies exactly one path segment, and the query is only ours.
      const [path, query] = url.split("?");
      expect(path.split("/")).toHaveLength(4); // "", "api", "media", <encoded id>
      expect(query).toBe(`w=${COVER_PREVIEW_WIDTH}&ar=${CARD_CROP_ASPECT}`);
    }
  });
});

describe("focalFromPoint", () => {
  it("PC-4: maps the frame's corners and centre to 0/1/0.5 at 3-decimal precision", () => {
    expect(focalFromPoint(rect, 100, 50)).toEqual({ x: 0, y: 0 });
    expect(focalFromPoint(rect, 300, 300)).toEqual({ x: 1, y: 1 });
    expect(focalFromPoint(rect, 200, 175)).toEqual({ x: 0.5, y: 0.5 });
    // 3dp, matching the hero's D-08 picker so the two agree on what a focal is.
    expect(focalFromPoint(rect, 133, 50).x).toBe(0.165);
  });

  it("PC-5: clamps a point outside the frame — never negative, never > 1", () => {
    expect(focalFromPoint(rect, -500, -500)).toEqual({ x: 0, y: 0 });
    expect(focalFromPoint(rect, 9999, 9999)).toEqual({ x: 1, y: 1 });
  });

  it("PC-5b: a zero-sized rect resolves to centre, not NaN/Infinity", () => {
    const unlaid = { left: 0, top: 0, width: 0, height: 0 };
    expect(focalFromPoint(unlaid, 10, 10)).toEqual({ x: 0.5, y: 0.5 });
  });
});

describe("nudgeFocal", () => {
  it("PC-6: each arrow moves one axis by one step and leaves the other alone", () => {
    expect(nudgeFocal(0.5, 0.5, 1, 0)).toEqual({ x: 0.5 + FOCAL_STEP, y: 0.5 });
    expect(nudgeFocal(0.5, 0.5, -1, 0)).toEqual({ x: 0.5 - FOCAL_STEP, y: 0.5 });
    expect(nudgeFocal(0.5, 0.5, 0, 1)).toEqual({ x: 0.5, y: 0.5 + FOCAL_STEP });
    expect(nudgeFocal(0.5, 0.5, 0, -1)).toEqual({ x: 0.5, y: 0.5 - FOCAL_STEP });
  });

  it("PC-7: clamps at the edges rather than wrapping to the far side", () => {
    expect(nudgeFocal(0, 0, -1, -1)).toEqual({ x: 0, y: 0 });
    expect(nudgeFocal(1, 1, 1, 1)).toEqual({ x: 1, y: 1 });
  });

  it("PC-8: nudging an unset focal starts from centre, not NaN", () => {
    // The arrow-key-before-any-click path — the keyboard user's entry point.
    expect(nudgeFocal(null, null, 1, 0)).toEqual({ x: 0.5 + FOCAL_STEP, y: 0.5 });
  });
});

describe("clearCover", () => {
  it("PC-9: clears all three fields together", () => {
    // The AC-A4.05 guard. A focal left behind is invisible in the browser and re-frames
    // the NEXT image the author picks with the previous one's composition.
    expect(clearCover()).toEqual({
      thumbnail_media_id: "",
      thumbnail_focal_x: null,
      thumbnail_focal_y: null,
    });
  });
});

describe("coverPatch", () => {
  it("PC-10: drops a focal that has no image behind it (PQ-21)", () => {
    const patch = coverPatch({
      thumbnail_media_id: "",
      thumbnail_focal_x: 0.2,
      thumbnail_focal_y: 0.8,
    });
    expect(patch).toEqual({
      thumbnail_media_id: null,
      thumbnail_focal_x: null,
      thumbnail_focal_y: null,
    });
  });

  it("PC-11: sends the image with explicit null focals when none is set", () => {
    // Explicit null, not omitted: null is how "auto-centre" is stored, and omitting the
    // key would leave a previously-saved focal in place on the row.
    expect(
      coverPatch({ thumbnail_media_id: ID, thumbnail_focal_x: null, thumbnail_focal_y: null }),
    ).toEqual({ thumbnail_media_id: ID, thumbnail_focal_x: null, thumbnail_focal_y: null });
  });

  it("PC-11b: passes a set focal through unchanged", () => {
    expect(
      coverPatch({ thumbnail_media_id: ID, thumbnail_focal_x: 0, thumbnail_focal_y: 0.333 }),
    ).toEqual({ thumbnail_media_id: ID, thumbnail_focal_x: 0, thumbnail_focal_y: 0.333 });
  });
});
