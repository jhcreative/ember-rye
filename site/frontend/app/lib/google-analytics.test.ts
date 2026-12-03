import { afterEach, describe, expect, it, vi } from "vitest";

import { gtagBootstrapSequence, loadGoogleAnalytics, shouldBootstrapGtag } from "./google-analytics";

// GA-02 — the pure half of the gtag bootstrap: the exact call sequence Basic Consent Mode
// fires once a visitor grants, and the double-fire guard that keeps a reopen from re-firing
// it. Both are provable without a DOM; `vitest.config.ts` runs `environment: "node"` for this
// template, so the impure half (loadGoogleAnalytics — DOM/window work, nonce mechanics) is
// proven on a real instance (PP-14), not here.

describe("gtagBootstrapSequence — the ordered gtag() calls Basic Consent Mode fires on grant", () => {
  it("fires default (all denied) BEFORE update BEFORE js BEFORE config", () => {
    const now = new Date("2026-08-26T00:00:00.000Z");
    const calls = gtagBootstrapSequence("G-ABC1234DEF", now);

    expect(calls).toEqual([
      [
        "consent",
        "default",
        {
          ad_storage: "denied",
          ad_user_data: "denied",
          ad_personalization: "denied",
          analytics_storage: "denied",
        },
      ],
      ["consent", "update", { analytics_storage: "granted" }],
      ["js", now],
      ["config", "G-ABC1234DEF"],
    ]);
  });

  it("is exactly four calls — no extra tag fires alongside the documented sequence", () => {
    expect(gtagBootstrapSequence("G-ABC1234DEF")).toHaveLength(4);
  });

  it("the default call denies ALL FOUR Consent Mode v2 signals, not just analytics_storage", () => {
    const [, , defaults] = gtagBootstrapSequence("G-ABC1234DEF")[0] as [
      string,
      string,
      Record<string, string>,
    ];
    expect(defaults).toEqual({
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
      analytics_storage: "denied",
    });
  });

  it("the update call grants ONLY analytics_storage — GA-02 never touches the ad signals", () => {
    const update = gtagBootstrapSequence("G-ABC1234DEF")[1];
    expect(update).toEqual(["consent", "update", { analytics_storage: "granted" }]);
  });

  it("the config call carries the site's own measurement id, not a placeholder", () => {
    const config = gtagBootstrapSequence("G-DIFFERENT01")[3];
    expect(config).toEqual(["config", "G-DIFFERENT01"]);
  });
});

describe("shouldBootstrapGtag — the double-fire guard (AC-GA-02.07)", () => {
  it("loads on a fresh grant that has not loaded yet", () => {
    expect(shouldBootstrapGtag("granted", false)).toBe(true);
  });

  it("never loads on denied or unknown, loaded or not", () => {
    expect(shouldBootstrapGtag("denied", false)).toBe(false);
    expect(shouldBootstrapGtag("unknown", false)).toBe(false);
    expect(shouldBootstrapGtag("denied", true)).toBe(false);
    expect(shouldBootstrapGtag("unknown", true)).toBe(false);
  });

  it("never loads again once already loaded, even on a repeat 'granted' notification", () => {
    // The decline -> reopen -> accept path: `notify()` fires 'granted' again for the same
    // visit. A subscriber must not treat a second notification as a second reason to load.
    expect(shouldBootstrapGtag("granted", true)).toBe(false);
  });
});

// BACKLOG-0442 — the SHAPE that reaches dataLayer. gtag.js processes only `Arguments` objects off
// dataLayer and silently skips a plain array, so a stub that pushes arrays loads the tag (GA
// reports it "connected") while consent, js and config never run and nothing is collected. The
// order tests above passed throughout; this is the test that would have caught it. `window` and
// `document` are the smallest stand-ins loadGoogleAnalytics touches (this suite runs in node).
describe("loadGoogleAnalytics — what it pushes onto dataLayer (BACKLOG-0442)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function load(): unknown[] {
    const win: { dataLayer?: unknown[] } = {};
    const appended: unknown[] = [];
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", {
      createElement: () => ({}),
      head: { appendChild: (el: unknown) => appended.push(el) },
    });
    loadGoogleAnalytics("G-TEST0442", "n0nce");
    expect(appended).toHaveLength(1);
    return win.dataLayer ?? [];
  }

  it("pushes every command as an Arguments object, never an array", () => {
    const entries = load();
    expect(entries).toHaveLength(gtagBootstrapSequence("G-TEST0442").length);
    for (const entry of entries) {
      expect(Object.prototype.toString.call(entry)).toBe("[object Arguments]");
    }
  });

  it("pushes the bootstrap sequence itself, in order, through window.gtag", () => {
    // The clock is frozen: the sequence carries `new Date()` for "js", and two reads a
    // millisecond apart failed the gate on 2026-10-30 (…965Z expected, …964Z received).
    vi.useFakeTimers({ now: new Date("2026-10-30T14:27:28.965Z"), toFake: ["Date"] });
    try {
      const entries = load().map((e) => Array.from(e as ArrayLike<unknown>));
      expect(entries).toEqual(gtagBootstrapSequence("G-TEST0442"));
    } finally {
      vi.useRealTimers();
    }
  });
});
