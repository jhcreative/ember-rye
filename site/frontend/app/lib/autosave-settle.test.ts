import { describe, expect, it } from "vitest";

import { settleSave } from "./autosave-settle";

// BACKLOG-0285 (0264's second path, in the feeds form, the page editor, Site → Contact and
// Fine print). An autosaving form sends `sent`; while the PUT is in flight the author keeps
// typing, so when the save returns the screen holds `screen`. The old code took the screen as
// saved (`form.reset({ ...form.values })`), which marked the newer edit clean without sending it.
//
// `dirty` below is useForm's own rule (useForm.ts, the `dirty` memo): any key whose value is
// not `Object.is` the baseline's. The form's next autosave fires only while that is true, so
// "the mid-save edit stays dirty" is the same statement as "the next save sends it".

type Values = Record<string, unknown>;

function dirty(values: Values, baseline: Values): boolean {
  return Object.keys(values).some((k) => !Object.is(baseline[k], values[k]));
}

/** What the form shows after the settle: the patch applied over the screen. */
function shown<T extends Values>(screen: T, patch: Partial<T>): T {
  return { ...screen, ...patch };
}

describe("settleSave — the baseline is what was SENT, not what is on screen", () => {
  it("an edit typed while the save was in flight stays dirty and stays on screen", () => {
    const sent = { title: "first", byline: "Ann" };
    const screen = { ...sent, title: "first and after" }; // typed mid-save
    const s = settleSave(sent, screen);

    expect(s.baseline).toEqual(sent);
    const after = shown(screen, s.patch);
    expect(after.title).toBe("first and after");
    expect(dirty(after, s.baseline)).toBe(true);
    expect(s.pending).toBe(true);
  });

  it("nothing typed mid-save: the form settles clean and nothing is pending", () => {
    const sent = { title: "first", byline: "Ann" };
    const s = settleSave(sent, sent);
    expect(dirty(shown(sent, s.patch), s.baseline)).toBe(false);
    expect(s.pending).toBe(false);
  });

  it("the save's cleaning reaches the screen for a field nobody touched mid-save", () => {
    // The page editor's reviews-cleaning (cleanFeedRowRecords): a half-filled review that did
    // not persist also leaves the editor. That has to keep working.
    const feeds = [{ records: ["whole", ""] }];
    const clean = (v: { title: string; feeds: { records: string[] }[] }) => ({
      ...v,
      feeds: v.feeds.map((f) => ({ records: f.records.filter(Boolean) })),
    });
    const sent = { title: "first", feeds };
    const screen = { ...sent, title: "first and after" };
    const s = settleSave(sent, screen, clean);

    const after = shown(screen, s.patch);
    expect(after.feeds).toEqual([{ records: ["whole"] }]);
    expect(after.feeds).toBe(s.baseline.feeds); // same reference → that key reads clean
    expect(after.title).toBe("first and after");
    expect(dirty(after, s.baseline)).toBe(true); // only the mid-save title is pending
  });

  it("a field edited mid-save keeps the author's newer value, uncleaned", () => {
    const clean = (v: { feeds: { records: string[] }[] }) => ({
      ...v,
      feeds: v.feeds.map((f) => ({ records: f.records.filter(Boolean) })),
    });
    const sent = { feeds: [{ records: ["a", ""] }] };
    const screen = { feeds: [{ records: ["a", "b typed mid-save"] }] };
    const s = settleSave(sent, screen, clean);

    expect(s.patch).toEqual({});
    expect(shown(screen, s.patch).feeds).toBe(screen.feeds);
    expect(dirty(shown(screen, s.patch), s.baseline)).toBe(true);
    expect(s.pending).toBe(true);
  });

  it("the next save of the mid-save edit settles the form clean", () => {
    const first = { title: "first" };
    const second = { title: "first and after" };
    settleSave(first, second); // the first save returns with the second edit on screen
    const s = settleSave(second, second); // the second edit's own save returns
    expect(dirty(shown(second, s.patch), s.baseline)).toBe(false);
  });
});
