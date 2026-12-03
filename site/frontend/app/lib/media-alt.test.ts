import { describe, expect, it } from "vitest";

import { altDraft, MEDIA_ALT_MAX } from "./media-alt";

describe("altDraft (BACKLOG-0251)", () => {
  it("a new description is sent trimmed", () => {
    expect(altDraft("  Heather speaking  ", null)).toEqual({ send: true, alt: "Heather speaking" });
  });
  it("blank clears to null, never an empty string", () => {
    expect(altDraft("   ", "old")).toEqual({ send: true, alt: null });
  });
  it("an unchanged draft sends nothing (trim-insensitive), including blank over nothing", () => {
    expect(altDraft("Same ", "Same")).toEqual({ send: false, reason: "unchanged" });
    expect(altDraft("", null)).toEqual({ send: false, reason: "unchanged" });
  });
  it("over the server's bound is refused before the request", () => {
    expect(altDraft("x".repeat(MEDIA_ALT_MAX + 1), null)).toEqual({
      send: false,
      reason: "too-long",
    });
    expect(altDraft("x".repeat(MEDIA_ALT_MAX), null).send).toBe(true);
  });
});
