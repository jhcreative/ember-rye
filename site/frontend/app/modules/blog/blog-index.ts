// Blog index — pure logic (BLOG-04). URL helpers + token-budget pagination, kept
// free of React AND of any core import so it unit-tests standalone (node env).
//
// IndexPost is the shape the index needs, structurally satisfied by the core
// ModuleChildPage the mount passes in — declared locally so this file has zero
// cross-package coupling and the vitest suite resolves without the app tree.
export interface IndexPost {
  slug: string;
  title: string;
  /** The real publish date (BLOG-06) — what the card shows and sorts by; falls back to
   * createdAt when absent (a published-but-unbackfilled row). Never updated_at. */
  publishedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * The ALBUM-02 EFFECTIVE cover for this post's index card (thumbnail → hero → gallery →
   * block → null), supplied by the module's /index endpoint via core's `_resolve_card_image`
   * and carried on the generic `ModuleChildPage.cardMediaId`. Null → the card falls back to
   * its typographic form, never a broken image. Optional so the vitest fixtures stay minimal.
   */
  cardMediaId?: string | null;
  cardFocalX?: number | null;
  cardFocalY?: number | null;
}

// AC-BLOG04.06 (PQ-1) — the index's served HTML stays under the token ceiling. BACKLOG-0448 AC-6:
// the page size is the backend's `BLOG_INDEX_PAGE_SIZE` (20), not a budget, and the
// `paginateByBudget` that claimed otherwise was referenced only by its own test, so it went. The
// ceiling is measured where it can be true, on the served HTML: blog-index-ssr.spec.ts.

/** ~1 token per 4 characters, the standard heuristic. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Clamp a 1-based page number into [1, pageCount]; a bad/absent value → page 1. */
export function clampPage(raw: string | number | null | undefined, pageCount: number): number {
  const n = typeof raw === "number" ? raw : parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(Math.floor(n), Math.max(1, pageCount));
}

/** Hierarchical public URL of a post: /{pillar}/{post} (matches ADR-0010 §3). */
export function postPath(pageSlug: string, postSlug: string): string {
  return `/${pageSlug}/${postSlug}`;
}

/** Absolute URL when a domain is known (JSON-LD/canonical prefer absolute); else
 *  the same-origin relative path. `domain` is the bare host (PUBLIC_SITE_DOMAIN). */
export function absoluteUrl(domain: string, path: string): string {
  const clean = domain.trim().replace(/\/+$/, "");
  return clean ? `https://${clean}${path}` : path;
}

// ── Tag nav (change #7 + additive multi-tag) — pure helpers, testable in node ──

/** The active tag SET from the URL's repeated `?tag=` values: trimmed, empties dropped,
 *  de-duplicated with first-seen order preserved. This is the additive (OR) filter's state —
 *  a post is shown if it carries ANY of these tags (the backend unions them). An empty array is
 *  the unfiltered index. Kept pure (no React) so the URL→set contract is unit-tested standalone. */
export function activeTagsFrom(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const slug = raw.trim();
    if (slug && !seen.has(slug)) {
      seen.add(slug);
      out.push(slug);
    }
  }
  return out;
}

/** A tag chip's href — the ADDITIVE toggle target. Clicking a chip ADDS its slug to the active set
 *  when absent, or REMOVES it when already active; the result is a real `/{pillar}?tag=a&tag=b` link
 *  (repeated params) that SERVER-filters the union with JS off. Removing the last active tag (or the
 *  empty "All" slug) resets to the bare pillar path (no `?tag=`). Each slug is URL-encoded. Pure /
 *  order-stable so page N of a given chip URL is deterministic. */
export function tagHref(pageSlug: string, slug: string, activeTags: readonly string[]): string {
  // The empty slug is the "All" chip — an explicit clear-all reset, never a toggle.
  if (!slug) return `/${pageSlug}`;
  const next = activeTags.includes(slug)
    ? activeTags.filter((t) => t !== slug) // already active → remove (toggle off)
    : [...activeTags, slug]; // not active → add (toggle on), appended for a stable order
  if (next.length === 0) return `/${pageSlug}`;
  const qs = next.map((t) => `tag=${encodeURIComponent(t)}`).join("&");
  return `/${pageSlug}?${qs}`;
}

/** The href of an index VIEW — the active tag set and a page number in one URL. The pager's
 *  target (BACKLOG-0199 AC-4): a filtered reader's page 2 stays filtered. Page 1 carries no
 *  `?page=` (the bare filtered path IS page 1), so a chip and its first page are one URL and
 *  cannot canonical against each other. Order-stable, each slug url-encoded. */
export function indexHref(
  pageSlug: string,
  activeTags: readonly string[],
  page: number,
): string {
  const parts = activeTags.map((t) => `tag=${encodeURIComponent(t)}`);
  if (page > 1) parts.push(`page=${page}`);
  return parts.length ? `/${pageSlug}?${parts.join("&")}` : `/${pageSlug}`;
}

/** BACKLOG-0203 — the blog's TAG COLLECTION for one tag: page 1 of the index filtered by it.
 *  The module's `tagCollectionHref` seam, so core's `/tag/{slug}` hub can 301 a posts-only hub
 *  here without spelling the blog's query string itself. Built by `indexHref`, the same builder
 *  as the chips, the pager and the canonical — so the redirect lands on exactly the URL the index
 *  names as canonical, and a crawler following it takes one hop, not two. */
export function tagCollectionHref(pageSlug: string, tagSlug: string): string {
  return indexHref(pageSlug, [tagSlug], 1);
}

// ── BACKLOG-0207 — each tag view is its own page, and a view of nothing is a 404 ──

/** One term of the blog's vocabulary as the index endpoint relays it (`nav_tags`). Declared
 *  locally, like `IndexPost`, so this file stays free of core imports; the core
 *  `ModuleNavTag` satisfies it structurally. */
export interface IndexNavTag {
  slug: string;
  name: string;
  count: number;
  description?: string | null;
}

/** What the index hands core for one request (the `indexView` seam's result, same shape). */
export interface BlogIndexView {
  notFound?: boolean;
  title?: string;
  description?: string;
  canonicalPath?: string;
}

/** A tag view's generated description, used only when the tag has none of its own: a fact
 *  the page itself proves (how many posts, which tag, in what order), never a summary we
 *  would have to invent (PQ-5). Madi writes the real ones on the tag (`description`). */
export function tagViewFallbackDescription(name: string, count: number): string {
  return `${count} ${count === 1 ? "post" : "posts"} tagged ${name}, newest first.`;
}

/**
 * The presentation of ONE index view (BACKLOG-0207 — Madi's live audit F-4, Angela's interim
 * rulings of 2026-09-24, each reversible when Madi's plan lands):
 *
 *   · UNFILTERED → `{}`: the pillar as authored ("Blog", its own description).
 *   · A filter naming ANY tag no published post of this blog carries — a typo, a retired tag,
 *     a product tag, `?tag=nope-dead` → `notFound`. `/blog?tag=nope-dead` used to answer 200,
 *     self-canonical and indexable, titled "Blog": a soft-404 reopened under `?tag=` after
 *     BACKLOG-0203 closed it under `/tag/`. The vocabulary is the set's own (published-only,
 *     pillar-scoped — `post_tag_counts`), so "not in it" means exactly "no post to show".
 *   · ONE live tag → its own title ("{Blog}: {Tag}", no dash: PQ-34), its own sentence, canonical = the view.
 *   · SEVERAL tags → a union view: titled by its tags, canonical to the bare index (the head
 *     also marks it noindex — see `blogIndexHead`). 25 of them were crawlable on Rockstar.
 *
 * Pure: everything it needs arrives as arguments, so it adds no read to the page.
 */
export function blogIndexView(args: {
  pageSlug: string;
  pageTitle: string;
  filterTags: readonly string[];
  page: number;
  navTags: readonly IndexNavTag[];
}): BlogIndexView {
  const { pageSlug, pageTitle, filterTags, page, navTags } = args;
  if (filterTags.length === 0) return {};
  const bySlug = new Map(navTags.filter((t) => t.count > 0).map((t) => [t.slug, t]));
  const terms = filterTags.map((slug) => bySlug.get(slug));
  if (terms.some((t) => t === undefined)) return { notFound: true };
  const live = terms as IndexNavTag[];
  const base = pageTitle.trim() || "Blog";
  if (live.length === 1) {
    const [tag] = live;
    return {
      title: `${base}: ${tag.name}`,
      description: tag.description?.trim() || tagViewFallbackDescription(tag.name, tag.count),
      canonicalPath: indexHref(pageSlug, [tag.slug], page),
    };
  }
  const names = live.map((t) => t.name).join(", ");
  return {
    title: `${base}: ${names}`,
    description: `Posts tagged ${names}, newest first.`,
    canonicalPath: indexHref(pageSlug, [], 1),
  };
}

/** Whether following a chip leads to a UNION view (two or more tags). Those views are
 *  noindex and canonical to the bare index, so a crawler gains nothing by walking them — and
 *  tags² × pages of them is what it would walk. `rel="nofollow"` on exactly those chips; a
 *  chip to a single-tag collection or back to the index stays followable, because those ARE
 *  the pages we want found. */
export function chipLeadsToUnion(slug: string, activeTags: readonly string[]): boolean {
  if (!slug) return false;
  const next = activeTags.includes(slug)
    ? activeTags.filter((t) => t !== slug)
    : [...activeTags, slug];
  return next.length > 1;
}

/** The head decision for a blog-index view.
 *
 *  A SINGLE-TAG view is **the blog's tag collection** and is INDEXABLE (BACKLOG-0199 AC-5,
 *  2026-09-22). A MULTI-TAG (union) view is not (BACKLOG-0207): `noindex,follow`, canonical to
 *  the bare index, no rel prev/next — it is a reader's convenience, not a page of its own. It used to be `noindex,follow` → canonical `/blog`, on the reasoning that the
 *  core `/tag/{slug}` hubs were the indexable tag pages. The blog no longer sends readers to
 *  those hubs — a post's tags now lead back to the filtered index — so leaving the filtered
 *  view uncrawlable would take Rockstar's five tag collections out of search entirely. It
 *  self-canonicals (page 1 to the bare filtered path, page 2+ to itself) and carries rel
 *  prev/next from the FILTERED total, which is what the pager already counts.
 *
 *  The index JSON-LD is still emitted only UNFILTERED: an `ItemList` naming the whole blog is
 *  one claim about one page, and repeating a subset of it per tag would be the same list
 *  asserted five ways. Pure (no React), so the crawl-directive logic is unit-tested standalone. */
export interface BlogIndexHead {
  canonicalUrl: string;
  robotsNoindex: boolean;
  prevUrl: string | null;
  nextUrl: string | null;
  emitJsonLd: boolean;
}

export function blogIndexHead(args: {
  pageSlug: string;
  siteDomain: string;
  currentPage: number;
  pageCount: number;
  activeTags: readonly string[];
}): BlogIndexHead {
  const { pageSlug, siteDomain, currentPage, pageCount, activeTags } = args;
  const filtered = activeTags.length > 0;
  if (activeTags.length > 1) {
    return {
      canonicalUrl: absoluteUrl(siteDomain, indexHref(pageSlug, [], 1)),
      robotsNoindex: true,
      prevUrl: null,
      nextUrl: null,
      emitJsonLd: false,
    };
  }
  // Every URL here is built by `indexHref`, so the canonical, the pager and a chip agree by
  // construction rather than by three places spelling the same query string.
  return {
    canonicalUrl: absoluteUrl(siteDomain, indexHref(pageSlug, activeTags, currentPage)),
    robotsNoindex: false,
    prevUrl:
      currentPage > 1
        ? absoluteUrl(siteDomain, indexHref(pageSlug, activeTags, currentPage - 1))
        : null,
    nextUrl:
      currentPage < pageCount
        ? absoluteUrl(siteDomain, indexHref(pageSlug, activeTags, currentPage + 1))
        : null,
    emitJsonLd: !filtered,
  };
}

/** Whether a tag chip reads as active (drives the projected chip + `aria-current`). A tag chip is
 *  active when its slug is in the active SET; the empty "All" chip is active only when NOTHING is
 *  filtered (the empty set). Named + exported so the additive "active chip" contract is asserted
 *  directly (change #7 + multi-tag). */
export function isTagActive(slug: string, activeTags: readonly string[]): boolean {
  return slug ? activeTags.includes(slug) : activeTags.length === 0;
}

/** The date on an index card, e.g. "May 15, 2025" (the reader's own locale and zone). A
 *  Published date set in the Workbench is stored at 12:00 UTC, so it is the same calendar day
 *  for a reader from UTC−11 to UTC+11 (BACKLOG-0454 AC-3). Unparseable → "" (no "Invalid Date"). */
export function formatIndexDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

/** The index's empty sentence (BACKLOG-0014, PQ-5; BACKLOG-0462 AC-3). TWO EMPTY STATES, NOT ONE:
 *  a filter that matches nothing is a fact about the FILTER, and "never published anything" is a
 *  fact about the blog; saying the second when the first is true makes a site look abandoned.
 *
 *  The no-match state is rare by construction now: a dead tag is a 404 (0207), live tags are a
 *  union (0199) and an over-range page clamps to the last one, so it needs a post to leave the
 *  view between the tag counts and the window. It stays because that can happen, and when it
 *  does it must not claim the blog is empty. */
export function emptyIndexCopy(activeTags: readonly string[]): { kind: "no-match" | "empty"; text: string } {
  if (activeTags.length === 0) return { kind: "empty", text: "No posts have been published yet." };
  return { kind: "no-match", text: activeTags.length > 1 ? "No posts match those tags." : "No posts match that tag." };
}

// ── The lead card (BACKLOG-0564, a site setting since BACKLOG-0577) ─────────────────────────────

/** The site's `blog_lead_card` from the root loader's data (`contact` is the site settings read).
 *  Anything but a literal `true` is off: unset is the index every site had before v1.1.10. */
export function leadSetting(rootData: unknown): boolean {
  const contact = (rootData as { contact?: { blog_lead_card?: unknown } | null } | null | undefined)
    ?.contact;
  return contact?.blog_lead_card === true;
}

/** The newest post leads as a wide card only when the site chose it, and only on page 1: page 2's
 *  first post is not the newest, and a lead there would say it was. */
export function leadsWithCard(setting: boolean, currentPage: number): boolean {
  return setting && currentPage === 1;
}

/** A focal point (0..1 each, from the media library) → a CSS `object-position`; centred when
 *  unset or not a finite number. Clamped, so nothing outside 0%..100% reaches the style. */
export function focalPosition(fx: number | null | undefined, fy: number | null | undefined): string {
  const pct = (v: number | null | undefined) =>
    v == null || !Number.isFinite(Number(v)) ? 50 : Math.round(Math.min(1, Math.max(0, Number(v))) * 1000) / 10;
  return `${pct(fx)}% ${pct(fy)}%`;
}
