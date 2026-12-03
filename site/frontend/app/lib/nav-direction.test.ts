import { describe, it, expect } from "vitest";

import {
  directionFromIndices,
  pathDepth,
  resolveDirection,
  type NavAction,
  type NavDirection,
} from "./nav-direction";

// AC-3: the direction util. Two rules — POP (back/forward button) follows the history index;
// PUSH/REPLACE (link click) follows hierarchy depth (child → pillar reads as Back).
describe("directionFromIndices (MOTION-01) — history index → direction (the POP path)", () => {
  it("push A→B→C is forward at each step", () => {
    expect(directionFromIndices(0, 1)).toBe("forward");
    expect(directionFromIndices(1, 2)).toBe("forward");
  });
  it("a lower next index is back; equal is the neutral forward default", () => {
    expect(directionFromIndices(2, 1)).toBe("back");
    expect(directionFromIndices(3, 3)).toBe("forward");
  });
});

describe("pathDepth (MOTION-01)", () => {
  it("counts non-empty path segments", () => {
    expect(pathDepth("/")).toBe(0);
    expect(pathDepth("/services")).toBe(1);
    expect(pathDepth("/services/web-design")).toBe(2);
    expect(pathDepth("/services/")).toBe(1); // trailing slash ignored
  });
});

describe("resolveDirection (MOTION-01) — POP honors the browser, PUSH honors hierarchy", () => {
  const pop = (prevIndex: number, nextIndex: number): NavDirection =>
    resolveDirection({ action: "POP", prevIndex, nextIndex, prevPath: "/x", nextPath: "/y" });
  const click = (prevPath: string, nextPath: string, action: NavAction = "PUSH"): NavDirection =>
    resolveDirection({ action, prevIndex: 0, nextIndex: 1, prevPath, nextPath });

  it("POP back button (index falls) = back; forward button (index rises) = forward", () => {
    expect(pop(2, 1)).toBe("back");
    expect(pop(1, 2)).toBe("forward");
  });

  it("PUSH pillar → child (deeper) = forward", () => {
    expect(click("/services", "/services/web-design")).toBe("forward");
  });

  it("PUSH child → its pillar (shallower) = back (John, 2026-07-16)", () => {
    expect(click("/services/web-design", "/services")).toBe("back");
  });

  it("PUSH child of pillar 1 → pillar 2 page (shallower) = back", () => {
    expect(click("/services/web-design", "/about")).toBe("back");
  });

  it("PUSH pillar → pillar (lateral, same depth) = forward", () => {
    expect(click("/services", "/about")).toBe("forward");
  });

  it("PUSH home → pillar (deeper) = forward; a REPLACE follows the same depth rule", () => {
    expect(click("/", "/services")).toBe("forward");
    expect(click("/services/web-design", "/services", "REPLACE")).toBe("back");
  });

  it("the browser button rule is INDEPENDENT of depth (a back POP to a deeper page is still back)", () => {
    // Reaching a deeper page via the Back button must stay `back` — the index wins for POP.
    expect(
      resolveDirection({ action: "POP", prevIndex: 3, nextIndex: 2, prevPath: "/a", nextPath: "/a/b/c" }),
    ).toBe("back");
  });
});

// ── Cross-document activations (ADR-0093 option A) ─────────────────────────────────────────
import { directionFromActivation, NAV_DIRECTION_INLINE } from "./nav-direction";

describe("directionFromActivation", () => {
  it("a traverse follows the history index, like POP", () => {
    expect(
      directionFromActivation({ navigationType: "traverse", fromIndex: 3, toIndex: 2, fromPath: "/a", toPath: "/a/b" }),
    ).toBe("back");
    expect(
      directionFromActivation({ navigationType: "traverse", fromIndex: 2, toIndex: 3, fromPath: "/a/b", toPath: "/a" }),
    ).toBe("forward");
  });

  it("a push follows hierarchy depth, like a link click", () => {
    expect(
      directionFromActivation({ navigationType: "push", fromIndex: 1, toIndex: 2, fromPath: "/services", toPath: "/services/web" }),
    ).toBe("forward");
    expect(
      directionFromActivation({ navigationType: "push", fromIndex: 1, toIndex: 2, fromPath: "/services/web", toPath: "/services" }),
    ).toBe("back");
  });

  it("a reload, a first document, or no activation gets no slide", () => {
    expect(
      directionFromActivation({ navigationType: "reload", fromIndex: 1, toIndex: 1, fromPath: "/a", toPath: "/a" }),
    ).toBeNull();
    expect(
      directionFromActivation({ navigationType: "push", fromIndex: null, toIndex: 0, fromPath: null, toPath: "/" }),
    ).toBeNull();
    expect(
      directionFromActivation({ navigationType: undefined, fromIndex: 0, toIndex: 1, fromPath: "/", toPath: "/a" }),
    ).toBeNull();
  });
});

// The inline copy root.tsx emits must agree with the pure function on every input class —
// run it in a stub window and compare.
describe("NAV_DIRECTION_INLINE", () => {
  function runInline(activation: {
    navigationType: string;
    from: { url: string; index: number } | null;
    entry: { url: string; index: number };
  }): string | null {
    let handler: (() => void) | null = null;
    const root = { attrs: new Map<string, string>() };
    const sandbox = {
      addEventListener: (name: string, fn: () => void) => {
        if (name === "pagereveal") handler = fn;
      },
      navigation: { activation },
      document: {
        documentElement: { setAttribute: (k: string, v: string) => root.attrs.set(k, v) },
      },
      URL,
    };
    new Function("addEventListener", "navigation", "document", "URL", NAV_DIRECTION_INLINE)(
      sandbox.addEventListener,
      sandbox.navigation,
      sandbox.document,
      sandbox.URL,
    );
    handler!();
    return root.attrs.get("data-nav-direction") ?? null;
  }
  const base = "http://x.test";
  const cases: Array<[Parameters<typeof runInline>[0], ReturnType<typeof directionFromActivation>]> = [
    [{ navigationType: "push", from: { url: `${base}/services`, index: 1 }, entry: { url: `${base}/services/web`, index: 2 } }, "forward"],
    [{ navigationType: "push", from: { url: `${base}/services/web`, index: 1 }, entry: { url: `${base}/services`, index: 2 } }, "back"],
    [{ navigationType: "traverse", from: { url: `${base}/a`, index: 3 }, entry: { url: `${base}/a/b`, index: 2 } }, "back"],
    [{ navigationType: "traverse", from: { url: `${base}/a/b`, index: 2 }, entry: { url: `${base}/a`, index: 3 } }, "forward"],
    [{ navigationType: "reload", from: { url: `${base}/a`, index: 1 }, entry: { url: `${base}/a`, index: 1 } }, null],
    [{ navigationType: "push", from: null, entry: { url: `${base}/`, index: 0 } }, null],
    // A `from` entry whose URL the Navigation API withholds (cross-origin) — no throw, no stamp.
    [{ navigationType: "push", from: { url: null as unknown as string, index: 0 }, entry: { url: `${base}/`, index: 1 } }, null],
  ];
  it("agrees with directionFromActivation on every input class", () => {
    for (const [activation, expected] of cases) {
      const pure = directionFromActivation({
        navigationType: activation.navigationType as never,
        fromIndex: activation.from?.index ?? null,
        toIndex: activation.entry.index,
        fromPath: activation.from?.url ? new URL(activation.from.url).pathname : null,
        toPath: new URL(activation.entry.url).pathname,
      });
      expect(pure).toBe(expected);
      expect(runInline(activation), JSON.stringify(activation)).toBe(expected);
    }
  });
});
