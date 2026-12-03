import { describe, expect, it } from "vitest";

import {
  addressNote,
  isGeneratedPostSlug,
  pageFullPath,
  renameEndpoint,
  renameSlugError,
} from "./page-rename";

describe("pageFullPath", () => {
  it("is /slug for a top-level page", () => {
    expect(pageFullPath(null, "about")).toBe("/about");
  });
  it("is /parent/slug for a child page", () => {
    expect(pageFullPath("services", "web-design")).toBe("/services/web-design");
  });
});

describe("renameEndpoint", () => {
  it("targets the top-level rename route with no parent", () => {
    expect(renameEndpoint(null, "about")).toBe("/api/pages/about/rename");
  });
  it("targets the child rename route with a parent", () => {
    expect(renameEndpoint("services", "web-design")).toBe(
      "/api/pages/services/web-design/rename",
    );
  });
});

describe("renameSlugError", () => {
  it("requires a value", () => {
    expect(renameSlugError("", "about")).toBe("Slug is required.");
  });
  it("rejects an invalid shape (reuses slugError)", () => {
    expect(renameSlugError("About Us", "about")).toMatch(/lowercase/);
  });
  it("rejects a reserved slug (reuses slugError)", () => {
    expect(renameSlugError("login", "about")).toMatch(/reserved/);
  });
  it("rejects renaming to the page's own current slug — nothing to redirect from", () => {
    expect(renameSlugError("about", "about")).toBe(
      "Enter a different slug to rename this page.",
    );
  });
  it("accepts a valid, different slug", () => {
    expect(renameSlugError("about-us", "about")).toBeUndefined();
  });
});

describe("BACKLOG-0253 — the Address block tells the truth about a new post's address", () => {
  it("recognises only the +Post placeholder, the same shape the server replaces", () => {
    expect(isGeneratedPostSlug("untitled-post-axnmor")).toBe(true);
    expect(isGeneratedPostSlug("untitled-post")).toBe(false);
    expect(isGeneratedPostSlug("private-event")).toBe(false);
  });

  it("a titled draft on the placeholder: says where it will publish", () => {
    expect(
      addressNote({
        slug: "untitled-post-axnmor",
        title: "Private event in Tampa, FL",
        publishedAt: null,
        parentSlug: "blog",
      }),
    ).toBe(
      "Publishes at /blog/private-event-in-tampa-fl. Follows the title until then.",
    );
  });

  it("an untitled draft: asks for a title rather than promising the placeholder", () => {
    expect(
      addressNote({ slug: "untitled-post-axnmor", title: "Untitled post", publishedAt: null, parentSlug: "blog" }),
    ).toMatch(/Add a title first/);
  });

  it("already public on the placeholder: names the problem and that Rename redirects", () => {
    expect(
      addressNote({
        slug: "untitled-post-axnmor",
        title: "Private event in Tampa, FL",
        publishedAt: "2026-09-25T10:00:00Z",
        parentSlug: "blog",
      }),
    ).toMatch(/Rename to fix this address.*redirects/);
  });

  it("an author-chosen slug: nothing to say", () => {
    expect(
      addressNote({ slug: "tampa", title: "Private event in Tampa, FL", publishedAt: null, parentSlug: "blog" }),
    ).toBeNull();
  });
});
