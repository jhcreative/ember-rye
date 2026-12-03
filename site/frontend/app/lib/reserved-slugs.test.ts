import { describe, expect, it } from "vitest";

import { isReservedSlug, isValidSlug, slugError, titleToSlug } from "./reserved-slugs";

describe("isValidSlug", () => {
  it("accepts lowercase letters, digits, hyphens", () => {
    expect(isValidSlug("about-us-2")).toBe(true);
  });
  it("rejects uppercase", () => {
    expect(isValidSlug("About")).toBe(false);
  });
  it("rejects a leading hyphen", () => {
    expect(isValidSlug("-about")).toBe(false);
  });
  it("rejects spaces", () => {
    expect(isValidSlug("about us")).toBe(false);
  });
  it("rejects an empty string", () => {
    expect(isValidSlug("")).toBe(false);
  });
});

describe("isReservedSlug", () => {
  it("flags framework-reserved slugs", () => {
    expect(isReservedSlug("login")).toBe(true);
    expect(isReservedSlug("site")).toBe(true);
    expect(isReservedSlug("home")).toBe(true);
  });
  it("does not flag an ordinary slug", () => {
    expect(isReservedSlug("about")).toBe(false);
  });
});

describe("slugError", () => {
  it("returns null for an acceptable slug", () => {
    expect(slugError("about-us")).toBeNull();
  });
  it("explains a bad shape", () => {
    expect(slugError("About Us")).toMatch(/lowercase/);
  });
  it("explains a reserved slug", () => {
    expect(slugError("api")).toMatch(/reserved/);
  });
});

describe("titleToSlug", () => {
  it("hyphenates and lowercases", () => {
    expect(titleToSlug("About Us!")).toBe("about-us");
  });
  it("trims leading/trailing hyphens", () => {
    expect(titleToSlug("  --Hello--  ")).toBe("hello");
  });
  it("caps at 64 chars", () => {
    expect(titleToSlug("a".repeat(100))).toHaveLength(64);
  });
});

describe("titleToSlug — parity with the server's title_to_slug (v0.9.96 cold review)", () => {
  it("a separator that lands on the 64th character is trimmed, as the server trims it", () => {
    // 63 letters then a space: the hyphen that replaces it is character 64. The server does
    // slug[:64].rstrip("-"); the editor must promise the address the server will publish.
    const title = `${"a".repeat(63)} beta`;
    expect(titleToSlug(title)).toBe("a".repeat(63));
    expect(titleToSlug(title).endsWith("-")).toBe(false);
  });

  it("an ordinary long title is unchanged by the trim", () => {
    expect(titleToSlug("x".repeat(80))).toBe("x".repeat(64));
  });
});

describe("BACKLOG-0265 — the Traffic tab's route name is reserved", () => {
  it("reserves analytics, so a page can't shadow /workbench/analytics", () => {
    expect(isReservedSlug("analytics")).toBe(true);
    expect(slugError("analytics")).toMatch(/reserved/);
  });
});

describe("ADR-0105 — the Workbench's Content and Audience sections are reserved", () => {
  it.each(["content", "audience"])("reserves %s, so a page can't shadow /workbench/%s", (slug) => {
    expect(isReservedSlug(slug)).toBe(true);
    expect(slugError(slug)).toMatch(/reserved/);
  });
});
