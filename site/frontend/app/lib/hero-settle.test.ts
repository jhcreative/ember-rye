import { describe, expect, it } from "vitest";

import {
  COARSE_POINTER_QUERY,
  SETTLE_VH,
  touchScrollDirection,
} from "./hero-settle";

// BACKLOG-0141. The direction rule is a pure function ON PURPOSE — the deadlock it replaced
// lived in an inference from scroll events, and there was no way to test that inference
// without a browser and a finger. This is the rule, in node, with no DOM: the finger's own
// travel decides, and nothing the page did or did not do in response can change the answer.
describe("touchScrollDirection", () => {
  it("a finger moving UP the screen scrolls the page DOWN", () => {
    expect(touchScrollDirection(600, 500)).toBe(1);
  });

  it("a finger moving DOWN the screen scrolls the page UP", () => {
    expect(touchScrollDirection(500, 600)).toBe(-1);
  });

  it("a finger that has not moved is neither", () => {
    expect(touchScrollDirection(500, 500)).toBe(0);
  });

  // The 0141 sequence, as the old inference saw it and as this rule sees it. Old: an upward
  // swipe near the floor is refused, the refusal produces no scroll event, `lastDir` stays
  // -1, and the NEXT swipe — downward — is read as upward and refused too. Here the second
  // gesture carries its own start and current positions, so its direction is its own.
  it("the gesture after a refused one is judged on its own travel, not the previous one's", () => {
    const refusedUpward = touchScrollDirection(300, 420);
    expect(refusedUpward).toBe(-1);
    const nextGestureDown = touchScrollDirection(420, 300);
    expect(nextGestureDown).toBe(1);
  });

  it("sub-pixel travel still resolves — the sign is what matters, not the magnitude", () => {
    expect(touchScrollDirection(100, 99.5)).toBe(1);
    expect(touchScrollDirection(100, 100.5)).toBe(-1);
  });
});

describe("the published constants", () => {
  // `--hero-settle-vh` is emitted from this at RENDER time (HeroShell.tsx) and the spacer is
  // sized from it in CSS. A drift here is the D-11 / HERO-03 regression class.
  it("SETTLE_VH is the 1.2 the spacer and HeroShell both derive from", () => {
    expect(SETTLE_VH).toBe(1.2);
  });

  // The e2e suite's device projects assert the mode a root resolved to via `data-hero-input`;
  // the query they reason about is this one, not a re-typed copy.
  it("the coarse-pointer query is the primary-pointer form", () => {
    expect(COARSE_POINTER_QUERY).toBe("(pointer: coarse)");
  });
});
