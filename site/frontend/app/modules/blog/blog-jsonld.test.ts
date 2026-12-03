import { describe, expect, it } from "vitest";

import { blogIndexJsonLd } from "./blog-jsonld";
import type { IndexPost } from "./blog-index";

function post(slug: string, title: string): IndexPost {
  // publishedAt (the editorial date) is DISTINCT from createdAt (the row-create date) so the
  // assertions prove datePublished tracks the publish date, not the create timestamp (Finding Y).
  return {
    slug,
    title,
    publishedAt: "2026-07-01T12:00:00Z",
    createdAt: "2026-07-05T09:00:00Z",
    updatedAt: "2026-07-05T12:00:00Z",
  };
}

const base = {
  pageSlug: "blog",
  indexTitle: "Blog",
  siteName: "Acme Studio",
  siteDomain: "acme.example",
};

// The builder now returns a PLAIN OBJECT (ADR-0041 — core's serializeJsonLd owns the
// `<`-escape); these assert the node shape directly. The escape guard is covered by
// app/lib/jsonld/serialize.test.ts.
describe("blogIndexJsonLd (AC-BLOG04.05)", () => {
  it("emits @type Blog with a lean blogPost[] — headline + url + datePublished, no articleBody", () => {
    const doc = blogIndexJsonLd({ ...base, posts: [post("first", "First Post")] });

    expect(doc["@type"]).toBe("Blog");
    expect(doc.name).toBe("Blog");
    expect(doc.url).toBe("https://acme.example/blog");
    expect(doc.publisher).toEqual({ "@type": "Organization", name: "Acme Studio" });

    expect(doc.blogPost).toHaveLength(1);
    const p = doc.blogPost[0];
    expect(p).toEqual({
      "@type": "BlogPosting",
      headline: "First Post",
      // The PUBLISH date (BLOG-06), not the createdAt row-time — matches the visible card so
      // the human date and the machine date agree (Finding Y). createdAt here is 07-05.
      datePublished: "2026-07-01T12:00:00Z",
      url: "https://acme.example/blog/first",
    });
    // The whole discipline: no body in the index.
    expect(p).not.toHaveProperty("articleBody");
  });

  it("datePublished falls back to createdAt when publishedAt is null (unbackfilled row)", () => {
    const p: IndexPost = {
      slug: "np",
      title: "No publish date",
      publishedAt: null,
      createdAt: "2026-06-01T00:00:00Z",
      updatedAt: "2026-06-02T00:00:00Z",
    };
    const doc = blogIndexJsonLd({ ...base, posts: [p] });
    expect(doc.blogPost[0].datePublished).toBe("2026-06-01T00:00:00Z");
  });

  it("carries NO email anywhere — publisher is an Organization NAME (Orly B-5)", () => {
    const doc = blogIndexJsonLd({ ...base, siteName: "Acme Studio", posts: [post("p", "P")] });
    // A byline/author email would look like user@host.tld; the only `@` in the doc are
    // schema.org's `@context`/`@type` keys, which are not emails.
    expect(JSON.stringify(doc)).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  });

  it("returns the RAW title in headline — escaping is core's job at serialize (AC-BLOG04.05)", () => {
    const doc = blogIndexJsonLd({ ...base, posts: [post("x", "</script><script>alert(1)")] });
    expect(doc.blogPost[0].headline).toBe("</script><script>alert(1)");
  });

  it("emits relative URLs when the domain is unset", () => {
    const doc = blogIndexJsonLd({ ...base, siteDomain: "", posts: [post("p", "P")] });
    expect(doc.url).toBe("/blog");
    expect(doc.blogPost[0].url).toBe("/blog/p");
  });

  it("emits an empty blogPost[] honestly for a blog with no posts", () => {
    const doc = blogIndexJsonLd({ ...base, posts: [] });
    expect(doc.blogPost).toEqual([]);
  });
});
