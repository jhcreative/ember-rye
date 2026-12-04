// RSS feed-discovery links for a page's tags (BLOG-02b / AC-BLOG02.09). Each tag on a page
// has a syndication feed at /rss/tag/{slug} (ADR-0034); this emits one
// `<link rel="alternate" type="application/rss+xml">` per tag so a feed reader or crawler
// discovers them from the document head — the standard mechanism, and the honest one: a
// page with no tags advertises no feed (we never point at a feed the page isn't in).
//
// Returned as React Router meta `link` descriptors so a route's meta() can spread them in.

import { moduleRegistry } from "../modules";

interface PageTag {
  slug: string;
  name: string;
}

/** The `link` meta descriptor shape both helpers below return. */
type RssLinkDescriptor = {
  tagName: "link";
  rel: string;
  type: string;
  href: string;
  title: string;
};

/** One `link` meta descriptor per tag → its /rss/tag/{slug} feed. Empty for an untagged page. */
export function rssAlternates(tags: readonly PageTag[] | undefined): RssLinkDescriptor[] {
  return (tags ?? []).map((t) => ({
    tagName: "link",
    rel: "alternate",
    type: "application/rss+xml",
    href: `/rss/tag/${encodeURIComponent(t.slug)}`,
    title: `${t.name} • RSS`,
  }));
}

/**
 * DOD-3 Finding A — the whole-INDEX feed-discovery link for a MODULE-mode page, dispatched
 * generically. Core reads the page's `moduleKey`, looks up the installed module, and asks it
 * for its aggregate feed via the `feedAlternate` seam — the module owns the href + title, so
 * CORE NAMES NO MODULE (the blog ↔ /rss/blog coupling lives in the blog module, not here).
 * This mirrors how `moduleJsonLdFor` resolves the owning module by registry key rather than
 * hardcoding a module name.
 *
 * Zero or one descriptors: empty for a non-module page (`moduleKey` null), a module without
 * the seam (Providers/Ecom), or a module that returns null for this page — so core, exactly
 * like the per-tag `rssAlternates`, never advertises a feed that isn't there (honest empty).
 */
export function moduleFeedAlternates(page: {
  moduleKey?: string | null;
  slug: string;
  title: string;
}): RssLinkDescriptor[] {
  if (!page.moduleKey) return [];
  const alt = moduleRegistry[page.moduleKey]?.feedAlternate?.({
    pageSlug: page.slug,
    title: page.title,
  });
  return alt
    ? [
        {
          tagName: "link",
          rel: "alternate",
          type: "application/rss+xml",
          href: alt.href,
          title: alt.title,
        },
      ]
    : [];
}
