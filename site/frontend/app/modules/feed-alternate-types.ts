// The module feed-discovery types, moved verbatim out of types.ts (BACKLOG-0266, paying for
// `feedTitleIsLink` under the BACKLOG-0233 shrink-only rule). types.ts re-exports both.

/**
 * A slim projection of a MODULE-MODE page (the mount pillar itself, e.g. `/blog`),
 * passed to a module's `feedAlternate` hook. Route-free and email-free — the module
 * needs only the operator-chosen slug + title to build its whole-index feed link.
 */
export interface ModuleFeedAlternateView {
  /** The mount page's slug (operator-chosen; e.g. 'blog'). Roots a module's feed URL. */
  pageSlug: string;
  /** The mount page's title — the module builds the feed link's channel title from it. */
  title: string;
}

/**
 * A whole-index feed-discovery descriptor a module returns from `feedAlternate`. Core
 * wraps it in one `<link rel="alternate" type="application/rss+xml">`; the module owns
 * both fields, so core names no feed of its own.
 */
export interface ModuleFeedAlternate {
  /** The feed URL (e.g. '/rss/blog'). */
  href: string;
  /** The link title (e.g. 'Blog — RSS'). */
  title: string;
}
