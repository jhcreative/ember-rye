import { describe, expect, it } from "vitest";

import {
  absoluteUrl,
  activeTagsFrom,
  blogIndexHead,
  blogIndexView,
  chipLeadsToUnion,
  indexHref,
  clampPage,
  emptyIndexCopy,
  estimateTokens,
  focalPosition,
  type IndexPost,
  isTagActive,
  leadSetting,
  leadsWithCard,
  postPath,
  tagCollectionHref,
  tagHref,
} from "./blog-index";

function post(slug: string, title = slug): IndexPost {
  return { slug, title, createdAt: "2026-07-01T00:00:00Z", updatedAt: "2026-07-02T00:00:00Z" };
}

describe("estimateTokens", () => {
  it("estimates ~1 token per 4 characters", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });
});

describe("clampPage", () => {
  it("clamps into [1, pageCount] and defaults a bad value to 1", () => {
    expect(clampPage("2", 3)).toBe(2);
    expect(clampPage("0", 3)).toBe(1);
    expect(clampPage("99", 3)).toBe(3);
    expect(clampPage("abc", 3)).toBe(1);
    expect(clampPage(null, 3)).toBe(1);
    expect(clampPage("2", 0)).toBe(1); // no pages → still page 1
  });
});

describe("url helpers", () => {
  it("builds hierarchical post paths", () => {
    expect(postPath("blog", "hello-world")).toBe("/blog/hello-world");
  });

  it("makes absolute URLs when a domain is set, relative otherwise", () => {
    expect(absoluteUrl("example.com", "/blog")).toBe("https://example.com/blog");
    expect(absoluteUrl("example.com/", "/blog")).toBe("https://example.com/blog");
    expect(absoluteUrl("", "/blog")).toBe("/blog");
  });
});

// ── Tag nav (change #7 + additive multi-tag) ──────────────────────────────────────
describe("activeTagsFrom (URL repeated ?tag= → the active set)", () => {
  it("keeps all values, trimmed, de-duped, empties dropped, first-seen order", () => {
    expect(activeTagsFrom(["wood-fire", "cocktails"])).toEqual(["wood-fire", "cocktails"]);
    expect(activeTagsFrom([" wood-fire ", "cocktails"])).toEqual(["wood-fire", "cocktails"]); // trim
    expect(activeTagsFrom(["wood-fire", "wood-fire"])).toEqual(["wood-fire"]); // de-dupe
    expect(activeTagsFrom(["wood-fire", "", "  "])).toEqual(["wood-fire"]); // drop empties
    expect(activeTagsFrom([])).toEqual([]); // unfiltered
  });
});

describe("tagHref (additive toggle)", () => {
  it("ADDS a slug to the active set (repeated ?tag=), preserving order", () => {
    expect(tagHref("blog", "cocktails", ["wood-fire"])).toBe("/blog?tag=wood-fire&tag=cocktails");
  });
  it("REMOVES an already-active slug (toggle off)", () => {
    expect(tagHref("blog", "wood-fire", ["wood-fire", "cocktails"])).toBe("/blog?tag=cocktails");
  });
  it("removing the last active tag resets to the bare pillar", () => {
    expect(tagHref("blog", "wood-fire", ["wood-fire"])).toBe("/blog");
  });
  it("adds to an empty set", () => {
    expect(tagHref("blog", "wood-fire", [])).toBe("/blog?tag=wood-fire");
  });
  it("the empty 'All' slug always clears the whole set", () => {
    expect(tagHref("blog", "", ["wood-fire", "cocktails"])).toBe("/blog");
    expect(tagHref("blog", "", [])).toBe("/blog");
  });
  it("url-encodes each slug", () => {
    expect(tagHref("journal", "sour dough", ["a b"])).toBe("/journal?tag=a%20b&tag=sour%20dough");
  });
});

describe("isTagActive (the projected chip / aria-current over the set)", () => {
  it("is true for any chip whose slug is in the active set", () => {
    expect(isTagActive("wood-fire", ["wood-fire", "cocktails"])).toBe(true);
    expect(isTagActive("cocktails", ["wood-fire", "cocktails"])).toBe(true);
    expect(isTagActive("wood-fire", ["cocktails"])).toBe(false);
  });
  it("'All' (empty slug) is active only when the set is empty", () => {
    expect(isTagActive("", [])).toBe(true); // the "All" chip, nothing filtered
    expect(isTagActive("", ["wood-fire"])).toBe(false); // "All" not active under any filter
  });
});

describe("indexHref (the pager's target — a filter and a page in one URL, BACKLOG-0199)", () => {
  it("page 1 is the bare path; a filter is kept at every page; each slug is encoded", () => {
    expect(indexHref("blog", [], 1)).toBe("/blog");
    expect(indexHref("blog", [], 3)).toBe("/blog?page=3");
    expect(indexHref("blog", ["podcast"], 1)).toBe("/blog?tag=podcast");
    expect(indexHref("blog", ["podcast"], 2)).toBe("/blog?tag=podcast&page=2");
    expect(indexHref("blog", ["a b", "c&d"], 2)).toBe("/blog?tag=a%20b&tag=c%26d&page=2");
  });
});

describe("tagCollectionHref (BACKLOG-0203 — where core's posts-only /tag hub 301s)", () => {
  it("is page 1 of the index filtered by the one tag, url-encoded", () => {
    expect(tagCollectionHref("blog", "news")).toBe("/blog?tag=news");
    expect(tagCollectionHref("journal", "a b")).toBe("/journal?tag=a%20b");
  });
  it("lands on the URL the filtered view names as its own canonical — one hop, not two", () => {
    const head = blogIndexHead({
      pageSlug: "blog",
      siteDomain: "example.com",
      currentPage: 1,
      pageCount: 3,
      activeTags: ["news"],
    });
    expect(head.canonicalUrl).toBe(`https://example.com${tagCollectionHref("blog", "news")}`);
    expect(head.robotsNoindex).toBe(false);
  });
});

describe("blogIndexHead (crawl directives)", () => {
  it("a SINGLE-tag view is the blog's INDEXABLE tag collection — self-canonical, rel prev/next from the FILTERED count, no index JSON-LD (BACKLOG-0199)", () => {
    // It used to be noindex → canonical /blog, because the core /tag/{slug} hubs were the
    // indexable tag pages. The blog no longer sends readers to those hubs (a post's tags come
    // back here), so this IS the tag collection and must be crawlable or the collections leave
    // search entirely.
    const head = blogIndexHead({
      pageSlug: "blog",
      siteDomain: "example.com",
      currentPage: 1,
      pageCount: 3,
      activeTags: ["wood-fire"],
    });
    expect(head.robotsNoindex).toBe(false);
    expect(head.canonicalUrl).toBe("https://example.com/blog?tag=wood-fire");
    expect(head.prevUrl).toBeNull();
    expect(head.nextUrl).toBe("https://example.com/blog?tag=wood-fire&page=2");
    // The ItemList names the whole blog; a subset per tag would assert the same list five ways.
    expect(head.emitJsonLd).toBe(false);
  });

  it("a MULTI-tag union view is noindex,follow → canonical /blog, no rel prev/next (BACKLOG-0207)", () => {
    // 25 of these were crawlable on Rockstar, each 200 and self-canonical, all titled "Blog":
    // tags² × pages of duplicates. The reader keeps the convenience; search does not see it.
    for (const currentPage of [1, 2]) {
      const head = blogIndexHead({
        pageSlug: "blog",
        siteDomain: "example.com",
        currentPage,
        pageCount: 3,
        activeTags: ["wood-fire", "cocktails"],
      });
      expect(head.robotsNoindex).toBe(true);
      expect(head.canonicalUrl).toBe("https://example.com/blog");
      expect(head.prevUrl).toBeNull();
      expect(head.nextUrl).toBeNull();
      expect(head.emitJsonLd).toBe(false);
    }
  });

  it("page 2 of a FILTERED view self-canonicals and keeps the filter in prev AND next", () => {
    const head = blogIndexHead({
      pageSlug: "blog",
      siteDomain: "example.com",
      currentPage: 2,
      pageCount: 3,
      activeTags: ["podcast"],
    });
    expect(head.canonicalUrl).toBe("https://example.com/blog?tag=podcast&page=2");
    // Page 1 is the BARE filtered path — a chip and its first page are one URL.
    expect(head.prevUrl).toBe("https://example.com/blog?tag=podcast");
    expect(head.nextUrl).toBe("https://example.com/blog?tag=podcast&page=3");
  });

  it("an UNFILTERED page self-canonicals, carries rel prev/next, and emits JSON-LD", () => {
    const head = blogIndexHead({
      pageSlug: "blog",
      siteDomain: "example.com",
      currentPage: 2,
      pageCount: 3,
      activeTags: [],
    });
    expect(head.robotsNoindex).toBe(false);
    expect(head.canonicalUrl).toBe("https://example.com/blog?page=2"); // self, not page 1
    expect(head.prevUrl).toBe("https://example.com/blog"); // page 1 = bare path
    expect(head.nextUrl).toBe("https://example.com/blog?page=3");
    expect(head.emitJsonLd).toBe(true);
  });

  it("page 1 unfiltered has no prev and canonicals to the bare pillar path", () => {
    const head = blogIndexHead({
      pageSlug: "blog",
      siteDomain: "example.com",
      currentPage: 1,
      pageCount: 1,
      activeTags: [],
    });
    expect(head.canonicalUrl).toBe("https://example.com/blog");
    expect(head.prevUrl).toBeNull();
    expect(head.nextUrl).toBeNull();
  });
});

describe("blogIndexView (BACKLOG-0207 — each tag view is its own page; a view of nothing is a 404)", () => {
  const navTags = [
    { slug: "podcast", name: "Podcast", count: 29, description: "Every episode, with show notes." },
    { slug: "science", name: "Science", count: 5 },
    { slug: "news", name: "News", count: 1, description: "   " },
  ];
  const base = { pageSlug: "blog", pageTitle: "Blog", page: 1, navTags };

  it("the unfiltered index presents as the pillar itself", () => {
    expect(blogIndexView({ ...base, filterTags: [] })).toEqual({});
  });

  it("a tag no published post carries is notFound — nonsense, retired, product-only alike", () => {
    // Rockstar: /blog?tag=nope-dead, ?tag=updates (retired), ?tag=rockstar-woman (product tag),
    // ?tag=menopause (0 posts) — every one answered 200, self-canonical, titled "Blog".
    for (const dead of ["nope-dead", "updates", "rockstar-woman", "menopause"]) {
      expect(blogIndexView({ ...base, filterTags: [dead] })).toEqual({ notFound: true });
    }
  });

  it("a union naming ANY dead tag is notFound too — it names something that is not here", () => {
    expect(blogIndexView({ ...base, filterTags: ["podcast", "menopause"] })).toEqual({
      notFound: true,
    });
  });

  it("a zero-count vocabulary entry is not a live tag", () => {
    const view = blogIndexView({
      ...base,
      filterTags: ["ghost"],
      navTags: [...navTags, { slug: "ghost", name: "Ghost", count: 0 }],
    });
    expect(view).toEqual({ notFound: true });
  });

  it("a live tag has its own title, the tag's own sentence, and canonical = the view", () => {
    expect(blogIndexView({ ...base, filterTags: ["podcast"] })).toEqual({
      title: "Blog: Podcast",
      description: "Every episode, with show notes.",
      canonicalPath: "/blog?tag=podcast",
    });
  });

  it("with no sentence of its own (or a blank one) the description is a fact the page proves", () => {
    expect(blogIndexView({ ...base, filterTags: ["science"] }).description).toBe(
      "5 posts tagged Science, newest first.",
    );
    expect(blogIndexView({ ...base, filterTags: ["news"] }).description).toBe(
      "1 post tagged News, newest first.",
    );
  });

  it("page 2 of a live tag canonicals to itself, filter kept", () => {
    expect(blogIndexView({ ...base, page: 2, filterTags: ["podcast"] }).canonicalPath).toBe(
      "/blog?tag=podcast&page=2",
    );
  });

  it("a union view is titled by its tags and canonical to the bare index", () => {
    expect(blogIndexView({ ...base, filterTags: ["podcast", "science"] })).toEqual({
      title: "Blog: Podcast, Science",
      description: "Posts tagged Podcast, Science, newest first.",
      canonicalPath: "/blog",
    });
  });
});

describe("chipLeadsToUnion (BACKLOG-0207 — which chips are rel=nofollow)", () => {
  it("from the bare index every chip opens a single-tag collection — followable", () => {
    expect(chipLeadsToUnion("podcast", [])).toBe(false);
  });
  it("from a tag view, another tag's chip opens a union — nofollow", () => {
    expect(chipLeadsToUnion("science", ["podcast"])).toBe(true);
  });
  it("the active chip toggles back to the bare index or a single tag — followable", () => {
    expect(chipLeadsToUnion("podcast", ["podcast"])).toBe(false);
    expect(chipLeadsToUnion("podcast", ["podcast", "science"])).toBe(false);
  });
  it("the All chip is never nofollow", () => {
    expect(chipLeadsToUnion("", ["podcast", "science"])).toBe(false);
  });
});

// BACKLOG-0462 AC-3 — the no-match copy for two live tags with no common post, and that it is not
// the empty copy (AC-09.02's "distinct from the empty copy", whose e2e went with 0207's 404).
describe("emptyIndexCopy — two empty states, not one", () => {
  it("two live tags with no common post: the no-match copy, distinct from the empty copy", () => {
    const twoTags = emptyIndexCopy(["menopause", "longevity"]);
    const none = emptyIndexCopy([]);
    expect(twoTags).toEqual({ kind: "no-match", text: "No posts match those tags." });
    expect(emptyIndexCopy(["menopause"])).toEqual({ kind: "no-match", text: "No posts match that tag." });
    expect(none).toEqual({ kind: "empty", text: "No posts have been published yet." });
    expect(twoTags.text).not.toBe(none.text);
  });
});

describe("the blog lead card is a site setting (BACKLOG-0577; 0564)", () => {
  it("is off when unset, today's index on every site upgraded from v1.1.8", () => {
    expect(leadSetting(undefined)).toBe(false);
    expect(leadSetting({ contact: null })).toBe(false);
    expect(leadSetting({ contact: { blog_lead_card: null } })).toBe(false);
    expect(leadSetting({ contact: { blog_lead_card: false } })).toBe(false);
    expect(leadSetting({ contact: { blog_lead_card: "true" } })).toBe(false);
  });

  it("is on when the site chose it, and leads page 1 only", () => {
    const on = leadSetting({ contact: { blog_lead_card: true } });
    expect(on).toBe(true);
    expect(leadsWithCard(on, 1)).toBe(true);
    expect(leadsWithCard(on, 2)).toBe(false);
    expect(leadsWithCard(false, 1)).toBe(false);
  });

  it("frames the uncropped lead cover on the focal point, clamped, centred when unset", () => {
    expect(focalPosition(0.25, 0.8)).toBe("25% 80%");
    expect(focalPosition(null, undefined)).toBe("50% 50%");
    expect(focalPosition(-1, 7)).toBe("0% 100%");
    expect(focalPosition(Number.NaN, 0.5)).toBe("50% 50%");
  });
});
