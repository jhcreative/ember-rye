import { describe, expect, it } from "vitest";

import { applyRingClearance, placeRing, ringClearance, type Rect } from "./ring-clearance";

// BACKLOG-0348: the geometry that keeps the selection ring off a floated image. The numbers are
// the desktop editor's, measured on the unfixed tree: a 1068px ring, a 400 × 300 image, 16px gap.
const imageRight: Rect = { left: 929, top: 260, right: 1329, bottom: 560 };
const imageLeft: Rect = { left: 271, top: 260, right: 671, bottom: 560 };
const ring = (top: number, bottom: number): Rect => ({ left: 266, top, right: 1334, bottom });

describe("ringClearance", () => {
  it("beside a right image for its whole height: the right edge moves to the middle of the gap", () => {
    expect(
      ringClearance({ ring: ring(255, 302), image: imageRight, side: "right", gap: 16, firstLineUnder: null }),
    ).toEqual({ side: "right", width: 1334 - (929 - 8), height: null });
  });

  it("beside a left image: the left edge moves past it, the same distance into the gap", () => {
    const c = ringClearance({ ring: ring(255, 302), image: imageLeft, side: "left", gap: 16, firstLineUnder: null });
    expect(c).toEqual({ side: "left", width: 671 + 8 - 266, height: null });
    expect(266 + c!.width).toBeGreaterThan(imageLeft.right); // the ring's new edge clears the image
  });

  it("a paragraph that runs on under the image gets a notch, closed halfway to its first line under", () => {
    // Lines beside the image to 572, the first full-width line at 584 (the image's foot is 560).
    const c = ringClearance({ ring: ring(340, 640), image: imageLeft, side: "left", gap: 16, firstLineUnder: 584 });
    expect(c).toEqual({ side: "left", width: 413, height: 560 + 12 - 340 });
  });

  it("the notch never closes on the image itself, even when a line starts flush with its foot", () => {
    const c = ringClearance({ ring: ring(340, 640), image: imageLeft, side: "left", gap: 16, firstLineUnder: 560 });
    expect(340 + c!.height!).toBeGreaterThan(imageLeft.bottom);
  });

  it("nothing to cut when the ring and the image do not meet: below it, beside it, or stacked", () => {
    expect(ringClearance({ ring: ring(600, 700), image: imageLeft, side: "left", gap: 16, firstLineUnder: 610 })).toBeNull();
    const list = { left: 690, top: 300, right: 1334, bottom: 360 }; // a flow-root <ul> already beside it
    expect(ringClearance({ ring: list, image: imageLeft, side: "left", gap: 16, firstLineUnder: null })).toBeNull();
  });

  it("a notch as tall as the ring is the full-height cut, not an L with nothing under it", () => {
    const c = ringClearance({ ring: ring(255, 302), image: imageLeft, side: "left", gap: 16, firstLineUnder: 900 });
    expect(c?.height).toBeNull();
  });
});

// Cold review finding 2: the DOM writes. No jsdom in the tree, and these two functions touch only
// attributes, inline style and classList (the non-ringed path returns before any layout read), so
// a hand-rolled fake shell covers them without adding a test DOM dependency.
function fakeEl(classes: string[] = []) {
  const attrs = new Map<string, string>();
  const props = new Map<string, string>();
  return {
    attrs,
    props,
    classList: { contains: (c: string) => classes.includes(c) },
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    removeAttribute: (k: string) => void attrs.delete(k),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    style: {
      setProperty: (k: string, v: string) => void props.set(k, v),
      removeProperty: (k: string) => void props.delete(k),
    },
    querySelector: () => null, // no figure: a ringed line measures to "no clearance"
  };
}
const asEl = (f: ReturnType<typeof fakeEl>) => f as unknown as HTMLElement;

describe("applyRingClearance / placeRing", () => {
  it("a full-height cut writes the side and the width, and no notch", () => {
    const shell = fakeEl();
    applyRingClearance(asEl(shell), { side: "left", width: 413, height: null });
    expect(shell.attrs.get("data-ring-side")).toBe("left");
    expect(shell.attrs.has("data-ring-notch")).toBe(false);
    expect(shell.props.get("--tlr-ring-cut-w")).toBe("413px");
    expect(shell.props.has("--tlr-ring-cut-h")).toBe(false);
  });

  it("a notch writes its height too, and null clears every trace", () => {
    const shell = fakeEl();
    applyRingClearance(asEl(shell), { side: "right", width: 413, height: 232 });
    expect(shell.attrs.get("data-ring-side")).toBe("right");
    expect(shell.attrs.get("data-ring-notch")).toBe("");
    expect(shell.props.get("--tlr-ring-cut-h")).toBe("232px");
    applyRingClearance(asEl(shell), null);
    expect([...shell.attrs.keys(), ...shell.props.keys()]).toEqual([]);
  });

  it("a cta editor (no ring) has inset 0 and no cut, and leaves a dirty shell clean", () => {
    const shell = fakeEl();
    applyRingClearance(asEl(shell), { side: "left", width: 413, height: 232 }); // the last line's cut
    expect(placeRing(asEl(fakeEl(["tlr-cta-editor"])), asEl(shell), 5)).toEqual({ inset: 0, cut: 0 });
    expect([...shell.attrs.keys(), ...shell.props.keys()]).toEqual([]);
  });

  it("a ringed line has the ring's inset; with no float to clear, no cut and a clean shell", () => {
    const shell = fakeEl();
    applyRingClearance(asEl(shell), { side: "left", width: 413, height: null });
    expect(placeRing(asEl(fakeEl(["tlr-sec-line-text"])), asEl(shell), 5)).toEqual({ inset: 5, cut: 0 });
    expect([...shell.attrs.keys(), ...shell.props.keys()]).toEqual([]);
  });
});
