import { describe, expect, it } from "vitest";

import { isCompleteFeedRow, type FeedCompletenessRow } from "./feed-completeness";

// A complete row of each kind; each test negates exactly one field so a pass can only come
// from the field under test.
function row(over: Partial<FeedCompletenessRow> = {}): FeedCompletenessRow {
  return {
    name: "providers",
    kind: "rss",
    url: "https://example.com/rss",
    records: [],
    module_key: "",
    feed_ref: "",
    ...over,
  };
}

const moduleRow = (over: Partial<FeedCompletenessRow> = {}) =>
  row({ kind: "module", url: "", module_key: "providers", feed_ref: "all", ...over });

const staticRow = (over: Partial<FeedCompletenessRow> = {}) =>
  row({ kind: "static", url: "", records: [{ text: "hi" }], ...over });

describe("isCompleteFeedRow", () => {
  describe("module feeds — the regression (bih-4 /mental-health, 2026-08-10)", () => {
    it("KEEPS a module feed that has no url, because it never has one", () => {
      // The whole bug in one assertion. This returned false for a month: the predicate
      // required a url of every non-static kind, and a module feed's items come from an
      // in-process provider (FEEDS-03d) with no fetch and therefore no url. The binding
      // was dropped on every save while the Feed block referencing it survived.
      expect(isCompleteFeedRow(moduleRow())).toBe(true);
    });

    it("drops a module feed with no module_key", () => {
      expect(isCompleteFeedRow(moduleRow({ module_key: "" }))).toBe(false);
    });

    it("drops a module feed with no feed_ref", () => {
      expect(isCompleteFeedRow(moduleRow({ feed_ref: "" }))).toBe(false);
    });

    it("drops a module feed whose module_key is only whitespace", () => {
      expect(isCompleteFeedRow(moduleRow({ module_key: "   " }))).toBe(false);
    });
  });

  describe("rss feeds", () => {
    it("keeps a named feed with a url", () => {
      expect(isCompleteFeedRow(row())).toBe(true);
    });

    it("drops one with no url — the only kind for which that means unfinished", () => {
      expect(isCompleteFeedRow(row({ url: "" }))).toBe(false);
    });

    it("drops one whose url is only whitespace", () => {
      expect(isCompleteFeedRow(row({ url: "   " }))).toBe(false);
    });
  });

  describe("static feeds", () => {
    it("keeps a named feed with records, url irrelevant", () => {
      expect(isCompleteFeedRow(staticRow())).toBe(true);
    });

    it("drops one with no records — an empty static feed is unusable", () => {
      expect(isCompleteFeedRow(staticRow({ records: [] }))).toBe(false);
    });
  });

  describe("the name, which every kind needs", () => {
    it.each([
      ["rss", row({ name: "" })],
      ["module", moduleRow({ name: "" })],
      ["static", staticRow({ name: "" })],
    ])("drops a nameless %s feed — a Feed block addresses it by name", (_kind, f) => {
      expect(isCompleteFeedRow(f)).toBe(false);
    });

    it("drops a whitespace-only name", () => {
      expect(isCompleteFeedRow(moduleRow({ name: "   " }))).toBe(false);
    });
  });

  // Guards the RULE rather than a case: this predicate and `feedRowToBinding` enumerate the
  // same union. An unrecognised kind falling through to the rss branch is how a future kind
  // repeats 2026-08-10 exactly — silently, since a filter cannot 422.
  it("an unknown kind falls through to the url check — the trap a new kind must avoid", () => {
    expect(isCompleteFeedRow(row({ kind: "sensor", url: "" }))).toBe(false);
    expect(isCompleteFeedRow(row({ kind: "sensor", url: "https://x/y" }))).toBe(true);
  });
});
