import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readCodePrefs, writeCodePrefs, DEFAULT_PREFS } from "./code-prefs";

const KEY = "tlr.code.columns.v1";

describe("readCodePrefs — SSR (no window)", () => {
  it("returns defaults when window is absent", () => {
    // Vitest's node environment has no `window` → exercises the SSR guard directly.
    expect(typeof window).toBe("undefined");
    expect(readCodePrefs()).toEqual(DEFAULT_PREFS);
  });
});

describe("readCodePrefs / writeCodePrefs — with storage", () => {
  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => (k in store ? store[k] : null),
        setItem: (k: string, v: string) => {
          store[k] = v;
        },
        removeItem: (k: string) => {
          delete store[k];
        },
      },
    };
  });

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("returns defaults when storage is empty", () => {
    expect(readCodePrefs()).toEqual(DEFAULT_PREFS);
  });

  it("round-trips a full prefs object", () => {
    const prefs = {
      widths: { html: 500, scss: 250, js: 150 },
      collapsed: { html: false, scss: true, js: false },
      activeSubTab: "js" as const,
    };
    writeCodePrefs(prefs);
    expect(readCodePrefs()).toEqual(prefs);
  });

  it("returns defaults on a corrupt (non-JSON) blob", () => {
    store[KEY] = "{not json";
    expect(readCodePrefs()).toEqual(DEFAULT_PREFS);
  });

  it("fills missing keys from defaults on a partial blob", () => {
    store[KEY] = JSON.stringify({ widths: { html: 480 }, activeSubTab: "scss" });
    const p = readCodePrefs();
    expect(p.widths.html).toBe(480); // supplied
    expect(p.widths.scss).toBe(DEFAULT_PREFS.widths.scss); // missing → default
    expect(p.activeSubTab).toBe("scss");
    expect(p.collapsed).toEqual(DEFAULT_PREFS.collapsed); // missing object → default
  });

  it("ignores a malformed field type (non-number width, bad subtab)", () => {
    store[KEY] = JSON.stringify({
      widths: { html: "wide" },
      activeSubTab: "nope",
    });
    const p = readCodePrefs();
    expect(p.widths.html).toBe(DEFAULT_PREFS.widths.html);
    expect(p.activeSubTab).toBe(DEFAULT_PREFS.activeSubTab);
  });
});
