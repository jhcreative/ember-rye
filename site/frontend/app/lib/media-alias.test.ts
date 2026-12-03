// BACKLOG-0511 — the library's stable-name field rules (lib/media-alias.ts).
import { describe, expect, it } from "vitest";

import { aliasDraft, namedMediaUrl } from "./media-alias";

describe("aliasDraft", () => {
  it("sends a slug, trimmed", () => {
    expect(aliasDraft("  footer-bangles ", null)).toEqual({
      send: true,
      alias: "footer-bangles",
    });
  });
  it("blank clears a saved name (null, never an empty string)", () => {
    expect(aliasDraft("  ", "footer-bangles")).toEqual({
      send: true,
      alias: null,
    });
  });
  it("sends nothing when nothing changed", () => {
    expect(aliasDraft("footer-bangles", "footer-bangles")).toEqual({
      send: false,
      reason: "unchanged",
    });
    expect(aliasDraft("", null)).toEqual({ send: false, reason: "unchanged" });
  });
  it.each([
    "Footer",
    "footer bangles",
    "footer_bangles",
    "-x",
    "x-",
    "a--b",
    "x.jpg",
    "../x",
  ])("refuses %s rather than rewriting it", (bad) => {
    expect(aliasDraft(bad, null)).toMatchObject({
      send: false,
      reason: "not-a-slug",
    });
  });
  it("refuses more than 60 characters", () => {
    expect(aliasDraft("a".repeat(61), null)).toMatchObject({
      send: false,
      reason: "too-long",
    });
  });
  it("the messages carry no dashes (PQ-34)", () => {
    const r = aliasDraft("Bad Name", null);
    expect(!r.send && r.reason !== "unchanged" && r.message).not.toMatch(
      /[–—]/,
    );
  });
});

it("the URL a site layer writes is the named rendition, never the original", () => {
  expect(namedMediaUrl("footer-bangles")).toBe(
    "/api/media/named/footer-bangles?w=1600",
  );
});
