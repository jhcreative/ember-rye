import { describe, expect, it } from "vitest";

import { attachPhotoPinch, MAX_SCALE, type PinchTarget } from "./photo-pinch";

// BACKLOG-0521 (Jen): the shared pinch/pan state machine, driven with two pointers in node. A fake
// <img> stands in for the DOM: it records listeners and the transform, and reports a fixed rest
// box. The rendered half (the cover and the gallery lightbox, real touch input) is the e2e's,
// `modules/blog/frontend-react/e2e/lightbox-pinch.spec.ts`, and a phone closes the story.

type Fn = (e: PointerEvent) => void;

function fakeImg(w = 300, h = 200) {
  const on = new Map<string, Set<Fn>>();
  const img: PinchTarget & { fire(type: string, id: number, x: number, y: number): void; listeners(): number } = {
    style: { transform: "" },
    getBoundingClientRect: () => ({ width: w, height: h }),
    setPointerCapture() {},
    addEventListener(type, fn) {
      if (!on.has(type)) on.set(type, new Set());
      on.get(type)!.add(fn);
    },
    removeEventListener(type, fn) {
      on.get(type)?.delete(fn);
    },
    fire(type, pointerId, clientX, clientY) {
      for (const fn of on.get(type) ?? []) fn({ pointerId, clientX, clientY } as PointerEvent);
    },
    listeners: () => [...on.values()].reduce((n, s) => n + s.size, 0),
  };
  return img;
}

/** The scale and pan the transform string carries. */
function read(t: string) {
  const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(t);
  return m ? { x: Number(m[1]), y: Number(m[2]), s: Number(m[3]) } : null;
}

/** Two fingers at ±d0 around (150,100), spread to ±d1. */
function pinch(img: ReturnType<typeof fakeImg>, d0: number, d1: number, release = true) {
  img.fire("pointerdown", 1, 150 - d0, 100);
  img.fire("pointerdown", 2, 150 + d0, 100);
  img.fire("pointermove", 1, 150 - d1, 100);
  img.fire("pointermove", 2, 150 + d1, 100);
  if (release) {
    img.fire("pointerup", 1, 150 - d1, 100);
    img.fire("pointerup", 2, 150 + d1, 100);
  }
}

describe("attachPhotoPinch", () => {
  it("two fingers spreading zoom the photo by their distance's ratio", () => {
    const img = fakeImg();
    attachPhotoPinch(img);
    pinch(img, 20, 50);
    expect(read(img.style.transform)?.s).toBeCloseTo(2.5);
  });

  it("the zoom stops at 4×, however far the fingers spread", () => {
    const img = fakeImg();
    attachPhotoPinch(img);
    pinch(img, 10, 200);
    expect(read(img.style.transform)?.s).toBe(MAX_SCALE);
  });

  it("a pinch inward never shrinks the photo below its rest size", () => {
    const img = fakeImg();
    attachPhotoPinch(img);
    pinch(img, 50, 10, false);
    expect(read(img.style.transform)?.s).toBe(1);
  });

  it("a pinch released at 1.02× or less goes back to rest", () => {
    const img = fakeImg();
    attachPhotoPinch(img);
    pinch(img, 50, 51); // 1.02×
    expect(read(img.style.transform)).toEqual({ x: 0, y: 0, s: 1 });
  });

  it("one finger pans a zoomed photo, held inside its rest box", () => {
    const img = fakeImg(300, 200);
    attachPhotoPinch(img);
    pinch(img, 20, 40); // 2×: the photo overflows by 150 px each side, 100 px top and bottom
    img.fire("pointerdown", 3, 100, 100);
    img.fire("pointermove", 3, 160, 130);
    expect(read(img.style.transform)).toEqual({ x: 60, y: 30, s: 2 });
    img.fire("pointermove", 3, 2000, -2000); // far past the edge
    expect(read(img.style.transform)).toEqual({ x: 150, y: -100, s: 2 });
  });

  it("one finger on a photo at rest does not pan it", () => {
    const img = fakeImg();
    attachPhotoPinch(img);
    img.fire("pointerdown", 1, 100, 100);
    img.fire("pointermove", 1, 180, 140);
    expect(img.style.transform).toBe("");
  });

  it("the finger left after a pinch carries on as a pan, from where it is", () => {
    const img = fakeImg(300, 200);
    attachPhotoPinch(img);
    pinch(img, 20, 40, false); // 2×, both fingers still down
    img.fire("pointerup", 2, 190, 100); // one lifts; finger 1 rests at (110, 100)
    img.fire("pointermove", 1, 130, 110);
    expect(read(img.style.transform)).toEqual({ x: 20, y: 10, s: 2 });
  });

  it("reset puts the photo back at rest and forgets the fingers", () => {
    const img = fakeImg();
    const p = attachPhotoPinch(img);
    pinch(img, 20, 60, false);
    p.reset();
    expect(img.style.transform).toBe("");
    img.fire("pointermove", 1, 0, 0); // a stale finger from before the reset moves nothing
    expect(img.style.transform).toBe("");
  });

  it("the rest box is read at the first touch, so a photo that loaded before attach still pans", () => {
    // The cover's original can already be decoded (cached) when the lightbox opens, so no `load`
    // fires for remeasure; without the first-touch read the rest box stays 0 and every pan clamps
    // to nothing.
    const img = fakeImg(300, 200);
    attachPhotoPinch(img); // remeasure never called
    pinch(img, 20, 40);
    img.fire("pointerdown", 3, 100, 100);
    img.fire("pointermove", 3, 140, 100);
    expect(read(img.style.transform)?.x).toBe(40);
  });

  it("destroy removes every listener and clears the transform", () => {
    const img = fakeImg();
    const p = attachPhotoPinch(img);
    expect(img.listeners()).toBe(4);
    pinch(img, 20, 60, false);
    p.destroy();
    expect(img.listeners()).toBe(0);
    expect(img.style.transform).toBe("");
  });
});
