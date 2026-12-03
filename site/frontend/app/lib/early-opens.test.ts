/**
 * BACKLOG-0248 — the inline capture that stops an early tap on a panel trigger from being lost.
 * The string is executed as-is (it is what ships in <head>) against a minimal document stand-in,
 * because this suite runs in node without a DOM.
 */
import { describe, expect, it } from "vitest";

import {
  EARLY_OPENS_INLINE,
  MOUNTED_ATTR,
  PENDING_OPEN_ATTR,
  takePendingOpen,
} from "./early-opens";

function fakeDocument() {
  const attrs = new Map<string, string>();
  let listener: ((e: unknown) => void) | null = null;
  let capture = false;
  const documentElement = {
    hasAttribute: (n: string) => attrs.has(n),
    getAttribute: (n: string) => (attrs.has(n) ? (attrs.get(n) as string) : null),
    setAttribute: (n: string, v: string) => void attrs.set(n, v),
    removeAttribute: (n: string) => void attrs.delete(n),
  };
  const doc = {
    documentElement,
    addEventListener: (type: string, fn: (e: unknown) => void, useCapture: boolean) => {
      if (type === "click") {
        listener = fn;
        capture = useCapture;
      }
    },
  };
  new Function("document", EARLY_OPENS_INLINE)(doc);
  const clickOn = (opens: string | null) =>
    listener?.({
      target: {
        closest: (sel: string) =>
          sel === "[data-tlr-opens]" && opens !== null
            ? { getAttribute: (n: string) => (n === "data-tlr-opens" ? opens : null) }
            : null,
      },
    });
  return { doc, attrs, clickOn, isCapture: () => capture };
}

describe("EARLY_OPENS_INLINE (BACKLOG-0248)", () => {
  it("records the panel a trigger asks for before the panels mount", () => {
    const f = fakeDocument();
    f.clickOn("feed-panel-0");
    expect(f.attrs.get(PENDING_OPEN_ATTR)).toBe("feed-panel-0");
  });
  it("listens in the capture phase, so nothing on the page can swallow the tap first", () => {
    expect(fakeDocument().isCapture()).toBe(true);
  });
  it("ignores clicks that are not on a trigger", () => {
    const f = fakeDocument();
    f.clickOn(null);
    expect(f.attrs.has(PENDING_OPEN_ATTR)).toBe(false);
  });
  it("the latest early tap wins", () => {
    const f = fakeDocument();
    f.clickOn("a");
    f.clickOn("b");
    expect(f.attrs.get(PENDING_OPEN_ATTR)).toBe("b");
  });
  it("stands aside once the enhancer has mounted, so a click is never handled twice", () => {
    const f = fakeDocument();
    f.attrs.set(MOUNTED_ATTR, "");
    f.clickOn("feed-panel-0");
    expect(f.attrs.has(PENDING_OPEN_ATTR)).toBe(false);
  });
});

describe("takePendingOpen", () => {
  it("hands the queued id to the enhancer once, then clears it", () => {
    const f = fakeDocument();
    f.clickOn("feed-panel-2");
    const root = f.doc as unknown as Document;
    expect(takePendingOpen(root)).toBe("feed-panel-2");
    expect(takePendingOpen(root)).toBeNull();
  });
  it("is null when nothing was tapped", () => {
    expect(takePendingOpen(fakeDocument().doc as unknown as Document)).toBeNull();
  });
});

// BACKLOG-0517 — the root's "this page runs script" stamp, before first paint.
import { SCRIPTING_ATTR, SCRIPTING_INLINE } from "./early-opens";

describe("SCRIPTING_INLINE (BACKLOG-0517)", () => {
  it("stamps the root so CSS can lay out script-only controls from the first paint", () => {
    const attrs = new Map<string, string>();
    const doc = { documentElement: { setAttribute: (k: string, v: string) => attrs.set(k, v) } };
    new Function("document", SCRIPTING_INLINE)(doc);
    expect(attrs.has(SCRIPTING_ATTR)).toBe(true);
  });
});
