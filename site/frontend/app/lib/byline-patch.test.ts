import { describe, expect, it } from "vitest";

import { bylinePatch } from "./byline-patch";

describe("bylinePatch (BACKLOG-0209)", () => {
  it("sends nothing when the byline was not touched — an author's autosave cannot 403 on it", () => {
    expect(bylinePatch("", "")).toEqual({});
    expect(bylinePatch("Guest Writer", "Guest Writer")).toEqual({});
  });

  it("treats whitespace-only edits as untouched (the server stores it collapsed)", () => {
    expect(bylinePatch("  Guest   Writer ", "Guest Writer")).toEqual({});
  });

  it("sends the collapsed name when it changed", () => {
    expect(bylinePatch(" Heather  Reilly Hiemstra ", "")).toEqual({ byline: "Heather Reilly Hiemstra" });
  });

  it("sends null to clear a byline that was set", () => {
    expect(bylinePatch("   ", "Guest Writer")).toEqual({ byline: null });
  });
});
