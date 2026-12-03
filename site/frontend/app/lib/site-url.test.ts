import { describe, expect, it } from "vitest";
import { canonicalPath, siteOrigin, siteUrl } from "./site-url";

describe("site-url (BACKLOG-0208)", () => {
  it("builds https from a bare host", () => {
    expect(siteOrigin("rockstarblends.com")).toBe("https://rockstarblends.com");
    expect(siteUrl("rockstarblends.com", "/shop/x")).toBe(
      "https://rockstarblends.com/shop/x",
    );
  });

  it("tolerates a scheme or trailing slash in the setting, and always answers https", () => {
    expect(siteOrigin("http://rockstarblends.com/")).toBe(
      "https://rockstarblends.com",
    );
    expect(siteUrl(" rockstarblends.com ", "shop")).toBe(
      "https://rockstarblends.com/shop",
    );
  });

  it("an unset domain is null — callers fall back to relative, never invent a host", () => {
    expect(siteOrigin("")).toBeNull();
    expect(siteOrigin(undefined)).toBeNull();
    expect(siteUrl(null, "/x")).toBeNull();
  });
});

describe("canonicalPath (BACKLOG-0222)", () => {
  it("drops a trailing slash — one or several — from a page path", () => {
    expect(canonicalPath("/about/")).toBe("/about");
    expect(canonicalPath("/blog/hemp-cannabis-sativa/")).toBe(
      "/blog/hemp-cannabis-sativa",
    );
    expect(canonicalPath("/shop//")).toBe("/shop");
  });

  it("keeps the root as the root, and leaves an unslashed path alone", () => {
    expect(canonicalPath("/")).toBe("/");
    expect(canonicalPath("//")).toBe("/");
    expect(canonicalPath("")).toBe("/");
    expect(canonicalPath("/shop/rockstar-woman")).toBe("/shop/rockstar-woman");
  });
});
