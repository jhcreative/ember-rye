// BACKLOG-0434 AC-4 — the reorder maths behind MediaTileGrid's drag, and the primitive's keyboard
// path. The browser half (a mouse drag at 1440, a touch drag at 390) is e2e/media-tile-drag.spec.ts.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MediaTileGrid, type MediaTile } from "./MediaTileGrid";
import {
  DRAG_START_PX,
  TOUCH_SLOP_PX,
  moveIndex,
  movedAnnouncement,
  pressMove,
  slotAt,
  type Slot,
} from "./media-tile-math";

describe("moveIndex — the array a drop or a Move makes", () => {
  const list = ["a", "b", "c", "d"];

  it("moves forward and back, keeping every other item's order", () => {
    expect(moveIndex(list, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveIndex(list, 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveIndex(list, 1, 3)).toEqual(["a", "c", "d", "b"]);
  });

  it("a drop on its own place, or an out-of-range target, is no move and a new array", () => {
    const same = moveIndex(list, 2, 2);
    expect(same).toEqual(list);
    expect(same).not.toBe(list);
    expect(moveIndex(list, 0, 99)).toEqual(["b", "c", "d", "a"]); // clamped to the end
    expect(moveIndex([], 0, 1)).toEqual([]);
    expect(list).toEqual(["a", "b", "c", "d"]); // never mutated
  });
});

describe("slotAt — which tile a pointer is over", () => {
  // Three 100×75 tiles in a row with 12px gaps, then a fourth on the next row.
  const slots: Slot[] = [
    { left: 0, top: 0, width: 100, height: 75 },
    { left: 112, top: 0, width: 100, height: 75 },
    { left: 224, top: 0, width: 100, height: 75 },
    { left: 0, top: 87, width: 100, height: 75 },
  ];

  it("the slot containing the point", () => {
    expect(slotAt(slots, 50, 30)).toBe(0);
    expect(slotAt(slots, 150, 10)).toBe(1);
    expect(slotAt(slots, 20, 120)).toBe(3);
  });

  it("a gap or the space past the last tile is the nearest slot, never a dead zone", () => {
    expect(slotAt(slots, 108, 30)).toBe(1); // in the gap, nearer the second centre
    expect(slotAt(slots, 600, 30)).toBe(2); // far right of the row
    expect(slotAt(slots, 300, 140)).toBe(3); // beside the last tile, on its row
    expect(slotAt([], 0, 0)).toBe(-1);
  });
});

describe("pressMove — when a press becomes a drag (PQ-10)", () => {
  it("a mouse or pen drags once it has travelled 5px; a smaller wobble is still a click", () => {
    expect(pressMove("mouse", DRAG_START_PX - 1, false)).toBe("wait");
    expect(pressMove("mouse", DRAG_START_PX, false)).toBe("drag");
    expect(pressMove("pen", 40, false)).toBe("drag");
  });

  it("a finger that moves before the hold is scrolling, and the press is let go", () => {
    expect(pressMove("touch", TOUCH_SLOP_PX, false)).toBe("wait");
    expect(pressMove("touch", TOUCH_SLOP_PX + 1, false)).toBe("cancel");
  });

  it("a finger that has rested through the hold drags, however it then moves", () => {
    expect(pressMove("touch", 0, true)).toBe("drag");
    expect(pressMove("touch", 200, true)).toBe("drag");
  });
});

describe("the live region's words", () => {
  it("names the item, its new place and the count, one-based", () => {
    expect(movedAnnouncement("Tailor Build", 0, 6)).toBe("Moved Tailor Build to position 1 of 6.");
    expect(movedAnnouncement("image 3", 4, 5)).toBe("Moved image 3 to position 5 of 5.");
  });
});

describe("MediaTileGrid — the keyboard path", () => {
  const tiles: MediaTile[] = [
    { key: 0, index: 0, media: null, label: "Edit image: A jar", name: "A jar" },
    { key: 1, index: 1, media: null, label: "Edit image, alt needed", name: "image 2", flag: "Alt needed" },
    { key: 2, index: 2, media: null, label: "Edit film: Tailor Build", name: "Tailor Build", title: "Tailor Build" },
  ];
  const html = renderToStaticMarkup(
    createElement(MediaTileGrid, { tiles, label: "Images in Summit", onOpen: () => {}, onReorder: () => {} }),
  );

  it("every tile is a native button, in order, in the tab sequence — Enter and Space open it", () => {
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
    expect(buttons).toHaveLength(3);
    for (const b of buttons) {
      expect(b).toContain('type="button"');
      expect(b).not.toContain("tabindex");
      expect(b).not.toContain("disabled");
    }
    expect(buttons.map((b) => /aria-label="([^"]+)"/.exec(b)?.[1])).toEqual([
      "Edit image: A jar",
      "Edit image, alt needed",
      "Edit film: Tailor Build",
    ]);
  });

  it("the list is named, the flag and the title are drawn, and a polite live region waits empty", () => {
    expect(html).toContain('aria-label="Images in Summit"');
    expect(html).toContain(">Alt needed<");
    expect(html).toContain(">Tailor Build<");
    expect(html).toMatch(/<p[^>]*role="status"[^>]*><\/p>/);
  });
});
