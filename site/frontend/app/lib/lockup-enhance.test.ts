import { afterEach, describe, expect, it, vi } from "vitest";

import { fitLockup } from "./lockup-enhance";

// No jsdom in this suite: the lockup is three stub elements with the methods the fit reads.
function lockup(nameWidth: number, subWidth: number, sub = "JAZZ SUPPER CLUB") {
  const props = new Map<string, string>();
  const el = (w: number, text = "") => ({
    getBoundingClientRect: () => ({ width: w }),
    textContent: text,
  });
  const nameEl = el(nameWidth, "Ember & Rye");
  const subEl = el(subWidth, sub);
  const root = {
    style: { setProperty: (k: string, v: string) => props.set(k, v) },
    querySelector: (sel: string) =>
      sel === ".tlr-lockup__name"
        ? nameEl
        : sel === ".tlr-lockup__sub"
          ? subEl
          : null,
  } as unknown as HTMLElement;
  return { root, props };
}

describe("the lockup's sub-line fit on public pages (BACKLOG-0565)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("tracks a short sub-line out to the name's width, in em", () => {
    vi.stubGlobal("getComputedStyle", () => ({ fontSize: "10px" }));
    const { root, props } = lockup(204, 141);
    fitLockup(root);
    const track = parseFloat(props.get("--tlr-lockup-track") ?? "");
    expect(track).toBeGreaterThan(0);
    expect(props.get("--tlr-lockup-scale")).toBe("1");
  });

  it("gives the same tracking at any size: the hero's lockup and the header's agree", () => {
    vi.stubGlobal("getComputedStyle", (el: { textContent: string }) => ({
      fontSize: el ? "10px" : "10px",
    }));
    const small = lockup(204, 141);
    fitLockup(small.root);
    vi.stubGlobal("getComputedStyle", () => ({ fontSize: "14.04px" }));
    const large = lockup(204 * 1.404, 141 * 1.404);
    fitLockup(large.root);
    expect(parseFloat(large.props.get("--tlr-lockup-track")!)).toBeCloseTo(
      parseFloat(small.props.get("--tlr-lockup-track")!),
      4,
    );
  });

  it("leaves a lockup that is not rendered at its natural tracking", () => {
    vi.stubGlobal("getComputedStyle", () => ({ fontSize: "10px" }));
    const { root, props } = lockup(0, 0);
    fitLockup(root);
    expect(props.get("--tlr-lockup-track")).toBe("0em");
  });
});
