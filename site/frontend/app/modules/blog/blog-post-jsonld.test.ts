import { describe, expect, it } from "vitest";

import { blogPostingNode, type PostJsonLdInput } from "./blog-post-jsonld";

function input(over: Partial<PostJsonLdInput> = {}): PostJsonLdInput {
  return {
    pillarSlug: "blog",
    postSlug: "winter-plumbing-tips",
    title: "Winter Plumbing Tips",
    status: "published",
    createdAt: "2026-07-01T12:00:00Z",
    updatedAt: "2026-07-05T09:30:00Z",
    metaDescription: "How to keep pipes from freezing.",
    heroMediaId: null,
    siteName: "Acme Studio",
    siteDomain: "acme.example",
    author: null,
    ...over,
  };
}

// Any real email matches this; the schema.org `@type`/`@context` keys do not.
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

describe("blogPostingNode (AC-BLOG02.05–08)", () => {
  it("emits a valid BlogPosting with the required properties (AC-BLOG02.05)", () => {
    const node = blogPostingNode(input()) as Record<string, unknown>;
    expect(node["@context"]).toBe("https://schema.org");
    expect(node["@type"]).toBe("BlogPosting");
    expect(node.headline).toBe("Winter Plumbing Tips");
    expect(node.datePublished).toBe("2026-07-01T12:00:00Z"); // createdAt (aligns with the index)
    expect(node.dateModified).toBe("2026-07-05T09:30:00Z"); // updatedAt
    expect(node.mainEntityOfPage).toBe("https://acme.example/blog/winter-plumbing-tips");
    expect(node.url).toBe("https://acme.example/blog/winter-plumbing-tips");
    expect(node.description).toBe("How to keep pipes from freezing.");
    expect(node.publisher).toEqual({ "@type": "Organization", name: "Acme Studio" });
  });

  // BLOG-06/BLOG-10 — datePublished prefers the real publish date; created_at is the fallback.
  describe("datePublished source (AC-10.02 — matches the visible post date)", () => {
    it("uses publishedAt when present (not createdAt)", () => {
      const node = blogPostingNode(
        input({ publishedAt: "2026-03-01T09:00:00Z" }),
      ) as Record<string, unknown>;
      expect(node.datePublished).toBe("2026-03-01T09:00:00Z");
    });

    it("falls back to createdAt when publishedAt is null/absent", () => {
      const nullish = blogPostingNode(
        input({ publishedAt: null }),
      ) as Record<string, unknown>;
      expect(nullish.datePublished).toBe("2026-07-01T12:00:00Z"); // createdAt
      const absent = blogPostingNode(input()) as Record<string, unknown>;
      expect(absent.datePublished).toBe("2026-07-01T12:00:00Z");
    });

    it("falls back to createdAt when publishedAt is blank", () => {
      const node = blogPostingNode(
        input({ publishedAt: "   " }),
      ) as Record<string, unknown>;
      expect(node.datePublished).toBe("2026-07-01T12:00:00Z");
    });
  });

  it("DRAFT emits nothing (AC-BLOG02.07)", () => {
    expect(blogPostingNode(input({ status: "draft" }))).toBeNull();
  });

  it("a titleless post emits nothing (never assert a blank headline)", () => {
    expect(blogPostingNode(input({ title: "   " }))).toBeNull();
  });

  it("caps the headline at 110 chars (AC-BLOG02.05)", () => {
    const long = "A".repeat(200);
    const node = blogPostingNode(input({ title: long })) as Record<string, unknown>;
    expect((node.headline as string).length).toBeLessThanOrEqual(110);
    expect(node.headline).toMatch(/…$/);
  });

  it("author is the site Organization when no display name resolves (AC-BLOG02.06)", () => {
    const node = blogPostingNode(input({ author: null })) as Record<string, unknown>;
    expect(node.author).toEqual({ "@type": "Organization", name: "Acme Studio" });
  });

  it("author is a Person ONLY when a real name resolves — never the email (AC-BLOG02.06, Orly B-5)", () => {
    const node = blogPostingNode(
      input({ author: { first_name: "Dana", last_name: "Okafor" } }),
    ) as Record<string, unknown>;
    expect(node.author).toEqual({ "@type": "Person", name: "Dana Okafor" });
  });

  it("NEVER carries an email anywhere in the node (structural — no email is a parameter)", () => {
    // Even if an email-shaped string were smuggled into a name field, the resolver treats
    // it as a name (not our concern) — but the login email the PAGE stores is not a param
    // of this builder at all, so it cannot appear. Assert the whole serialized node is clean.
    const node = blogPostingNode(input());
    expect(JSON.stringify(node)).not.toMatch(EMAIL_RE);
  });

  // BLOG-07 — the author now arrives as the backend's email-free projection shape
  // (`author_display_name`: `{ first_name, last_name }` with nullable parts, or null).
  // These pin that blogPostingNode resolves THAT exact shape — the wiring in index.ts
  // passes `page.authorDisplayName` straight through, so this is the contract it feeds.
  describe("author projection (BLOG-07)", () => {
    it("resolves a full name to a Person (AC-07.03)", () => {
      const node = blogPostingNode(
        input({ author: { first_name: "Dana", last_name: "Okafor" } }),
      ) as Record<string, unknown>;
      expect(node.author).toEqual({ "@type": "Person", name: "Dana Okafor" });
    });

    it("resolves a partial name (one part null) to a Person", () => {
      const node = blogPostingNode(
        input({ author: { first_name: "Dana", last_name: null } }),
      ) as Record<string, unknown>;
      expect(node.author).toEqual({ "@type": "Person", name: "Dana" });
    });

    it("falls back to the site Organization when the projection is null (AC-07.02)", () => {
      const node = blogPostingNode(input({ author: null })) as Record<string, unknown>;
      expect(node.author).toEqual({ "@type": "Organization", name: "Acme Studio" });
    });

    it("carries no email even when a full projection resolves (AC-07.01, structural)", () => {
      const node = blogPostingNode(
        input({ author: { first_name: "Dana", last_name: "Okafor" } }),
      );
      expect(JSON.stringify(node)).not.toMatch(EMAIL_RE);
    });
  });

  it("omits image when there is no hero, and includes an absolute image when there is", () => {
    const noImg = blogPostingNode(input({ heroMediaId: null })) as Record<string, unknown>;
    expect(noImg).not.toHaveProperty("image");
    const withImg = blogPostingNode(
      input({ heroMediaId: "abc-123" }),
    ) as Record<string, unknown>;
    expect(withImg.image).toBe("https://acme.example/api/media/abc-123");
  });

  it("omits description when there is none (no hollow field)", () => {
    const node = blogPostingNode(input({ metaDescription: null })) as Record<string, unknown>;
    expect(node).not.toHaveProperty("description");
  });

  it("emits relative URLs when the domain is unset", () => {
    const node = blogPostingNode(input({ siteDomain: "" })) as Record<string, unknown>;
    expect(node.url).toBe("/blog/winter-plumbing-tips");
  });

  it("returns the RAW title in headline — escaping is core's job at serialize (AC-BLOG02.08)", () => {
    // The builder returns a plain object; the `<`-escape happens in core's serializeJsonLd.
    // Here we prove the node carries the exact title, so the escape has real input to guard.
    const node = blogPostingNode(
      input({ title: "</script><script>alert(1)" }),
    ) as Record<string, unknown>;
    expect(node.headline).toBe("</script><script>alert(1)");
  });
});

// BACKLOG-0206 (Madi F-7) — a cover-only post still carries `image`; the hero wins when present.
describe("blogPostingNode image — hero, else the effective cover (BACKLOG-0206)", () => {
  it("a cover-only post carries its cover", () => {
    const n = blogPostingNode(
      input({
        siteDomain: "rockstarblends.com",
        heroMediaId: null,
        coverMediaId: "cover-1",
      }),
    );
    expect((n as Record<string, unknown> | null)?.image).toBe("https://rockstarblends.com/api/media/cover-1");
  });
  it("the hero wins over the cover", () => {
    const n = blogPostingNode(
      input({
        siteDomain: "rockstarblends.com",
        heroMediaId: "hero-1",
        coverMediaId: "cover-1",
      }),
    );
    expect((n as Record<string, unknown> | null)?.image).toBe("https://rockstarblends.com/api/media/hero-1");
  });
  it("no picture → no image key", () => {
    const n = blogPostingNode(input({ heroMediaId: null, coverMediaId: null }));
    expect(n && "image" in n).toBe(false);
  });
});

// BACKLOG-0342 — a credited picture is an ImageObject with creditText; uncredited stays a URL.
describe("blogPostingNode image — the credit (BACKLOG-0342)", () => {
  it("a credited image becomes an ImageObject carrying creditText", () => {
    const n = blogPostingNode(
      input({ siteDomain: "rockstarblends.com", coverMediaId: "cover-1", imageCredit: " Photo: Jane Doe " }),
    ) as Record<string, unknown> | null;
    expect(n?.image).toEqual({
      "@type": "ImageObject",
      url: "https://rockstarblends.com/api/media/cover-1",
      creditText: "Photo: Jane Doe",
    });
  });
  it("no credit keeps the bare URL (no hollow ImageObject)", () => {
    const n = blogPostingNode(
      input({ siteDomain: "rockstarblends.com", coverMediaId: "cover-1", imageCredit: "  " }),
    ) as Record<string, unknown> | null;
    expect(n?.image).toBe("https://rockstarblends.com/api/media/cover-1");
  });
});


// BACKLOG-0582 (Madi) — the author's page: the site page that declares that Person (the backend's
// `author_url`), stated absolute so a reader can tie the name to a page about them.
describe("blogPostingNode author url (BACKLOG-0582)", () => {
  const heather = { first_name: "Heather Reilly", last_name: "Hiemstra" };

  it("a Person author carries the absolute url of the page about them", () => {
    const node = blogPostingNode(
      input({ author: heather, authorUrl: "/about" }),
    ) as Record<string, unknown>;
    expect(node.author).toEqual({
      "@type": "Person",
      name: "Heather Reilly Hiemstra",
      url: "https://acme.example/about",
    });
  });

  it("unset, or with no domain to make it absolute, the author is as before", () => {
    const person = { "@type": "Person", name: "Heather Reilly Hiemstra" };
    for (const over of [
      { authorUrl: null },
      {},
      { authorUrl: "/about", siteDomain: "" },
    ]) {
      const node = blogPostingNode(input({ author: heather, ...over })) as Record<
        string,
        unknown
      >;
      expect(node.author).toEqual(person);
    }
  });

  it("the Organization fallback never borrows a Person's page", () => {
    const node = blogPostingNode(input({ authorUrl: "/about" })) as Record<string, unknown>;
    expect(node.author).toEqual({ "@type": "Organization", name: "Acme Studio" });
  });
});
