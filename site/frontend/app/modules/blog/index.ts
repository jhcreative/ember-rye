// Blog module frontend entry (BLOG-04, ADR-0039 / ADR-0029). The scaffold injects a
// static import of this `blogModule` into the core app/modules/index.ts registry
// (the Providers/Cesar install path — vendoring this dir is all that's needed).
//
// `Component` is the public /blog index surface (server-rendered post list +
// tag filter). Blog is a NO-TABLE module (ADR-0040): a post is a CORE child page
// with nothing extra. `Editor` (ADR-0047) is the Posts console — the /blog pillar's
// admin surface where posts are listed and created (create-and-navigate); the pillar's
// editor shows Page + Posts. Posts are managed in the console, not the global tree.
import { lazy } from "react";
import type {

  ModuleEntry,
  ModuleFeedAlternate,
  ModuleFeedAlternateView,
  ModulePageRenderContext,
  ModulePageView,
  ModuleServerContext,
} from "../types";
import { BlogIndex } from "./BlogIndex";
import { blogIndexView, tagCollectionHref } from "./blog-index";
import { displayName } from "./byline";
import { buildPostBody, type FeaturedImage } from "./blog-post-body";
import {
  featuredAlt,
  fetchPostChrome,
  featuredCoverSize,
  type PostChrome,
} from "./blog-post-chrome";
import { blogPostingNode } from "./blog-post-jsonld";
import { coverSrcSet } from "./cover-renditions";
import { RESPONSIVE_WIDTHS, mediaSrc, responsiveSrc } from "../../lib/media-url";
import "./blog-post.scss";
import { MQ_BELOW_DESKTOP, MQ_COMPOSE_BELOW_DESKTOP } from "../../lib/breakpoints";

// BACKLOG-0132 — the ADMIN surfaces below are LAZY on purpose. This entry is imported by
// core's module registry, which every route imports (ADR-0029) and which is a `manualChunks`
// branch, so anything reachable statically from here lands in the chunk EVERY PUBLIC PAGE
// downloads. Measured on a three-module instance before this change: 91 KB of module code and
// 48 KB of workbench-only primitives on a brochure page. `lazy()` returns a value assignable
// to `ComponentType`, so the module contract is unchanged; core renders these behind
// `AdminSurface`'s Suspense boundary. The PUBLIC fields stay static — the registry must still
// resolve a module synchronously during SSR.
const BlogAdmin = lazy(() =>
  import("./BlogAdmin").then((m) => ({ default: m.BlogAdmin })),
);
const BlogScorePanel = lazy(() =>
  import("./BlogScorePanel").then((m) => ({ default: m.BlogScorePanel })),
);

// The fold's cover is the WHOLE image (John, 2026-09-21: "show full image in available space,
// landscape or portrait — don't make above the fold taller to accommodate the image"): the
// UNCROPPED responsive renditions, fitted by CSS inside the 400px column and never taller
// than 400px (blog-post.scss). The index TILE stays the 1:1 crop — a tile is a fixed cell; a
// fold shows the picture as it is. 400 is the 1x source, 900 the retina source.
const [FEATURED_WIDTH_1X, , FEATURED_WIDTH_2X] = RESPONSIVE_WIDTHS;
// The slot is the 400px right column at desktop; below the desktop breakpoint the cover takes
// the column's width (a phone's ~350px). Over-declaring on the small side is the safe direction.
const FEATURED_SIZES = `${MQ_BELOW_DESKTOP} 92vw, 400px`;
// BACKLOG-0403 — a PLAIN post (no feature tag) has no fold, so its cover is not in a 400px column:
// it centres in the reading measure, capped 400px TALL only, so a 3:2 cover sets ~600px wide and a
// 16:9 ~711px. Declaring 400px there made a 1x screen pick the 400w file and upscale it (Cesar's cold
// read). The measure is the honest slot: 720px, the most the cover can take beside nothing.
const PLAIN_FEATURED_SIZES = `${MQ_BELOW_DESKTOP} 92vw, 720px`;
// BACKLOG-0505 — the IMAGE-LED cover: one column (≤900px, the compose breakpoint) it is the
// column's width; beside the text it is the larger of two columns (1.6fr : 1fr) of a page that
// opens to 1280px, about 750px at most, and capped by the viewport's height less the header, so
// a portrait is narrower still (blog-post.scss). Stated a little over on purpose: a slot
// declared too small is the soft picture 0504 fixed.
function imageLedSizes(size: { width: number; height: number } | null | undefined): string {
  const byHeight = size ? `, calc((100vh - 96px) * ${size.width} / ${size.height})` : "";
  return `${MQ_COMPOSE_BELOW_DESKTOP} 92vw, min(58vw, 780px${byHeight})`;
}

/**
 * Resolve the post's FEATURED lead image from the post's EFFECTIVE cover — the SAME
 * thumbnail→hero→gallery→block resolution the index card uses (`resolve_card_image`, ALBUM-02),
 * computed server-side and threaded onto the post chrome as `cardMediaId` (+ focal). This
 * REPLACES the former `page.heroMediaId` source: the seeded posts set a THUMBNAIL (not a hero),
 * so the hero source rendered a blank featured image while the index card showed the thumbnail.
 * Now the post's featured lead and its index card pull one resolved source — the fold at the
 * UNCROPPED rendition (whole picture), the tile at the 1:1 crop. No cover → null → the
 * template renders nothing (honest-empty, PQ-5).
 */
function resolveFeatured(
  chrome: PostChrome,
  title: string,
  feature: boolean,
  lightbox: boolean,
  imageLed = false,
): FeaturedImage | null {
  const id = chrome.cardMediaId;
  if (!id) return null;
  // BACKLOG-0518 — an image-led cover reserves its box whatever its source width.
  const size = featuredCoverSize(chrome, feature && imageLed, FEATURED_WIDTH_2X);
  // No focal point here since 2026-09-21: the fold shows the WHOLE picture (uncropped), so
  // there is nothing to aim a crop at; the index tile's 1:1 crop still honours it.
  return {
    src: responsiveSrc(id, FEATURED_WIDTH_1X),
    // BACKLOG-0504 — a FEATURE cover offers the library's wider renditions up to its own pixels
    // (cover-renditions.ts), so a 3x phone or a wider layout gets the file it draws. The plain
    // post keeps the 400w/900w pair it had: its slot and sizes were not in the ticket.
    srcSet: feature
      ? coverSrcSet(id, chrome.cardWidth)
      : `${responsiveSrc(id, FEATURED_WIDTH_1X)} ${FEATURED_WIDTH_1X}w, ` +
        `${responsiveSrc(id, FEATURED_WIDTH_2X)} ${FEATURED_WIDTH_2X}w`,
    sizes: !feature ? PLAIN_FEATURED_SIZES : imageLed ? imageLedSizes(size) : FEATURED_SIZES,
    // BACKLOG-0219 — the picture's own alt, the title only when it has none (featuredAlt).
    alt: featuredAlt(chrome, title),
    // BACKLOG-0204 — the cover's intrinsic pair, only when the box it reserves is provably the
    // loaded picture's box: a source at least as wide as the LARGEST candidate above (see
    // `reservableCoverSize`). Otherwise null and the fold renders exactly as before. An image-led
    // cover sends it whenever it is known (BACKLOG-0518, `featuredCoverSize`).
    size,
    // BACKLOG-0342 — the picture's own caption and credit, from the library.
    caption: chrome.cardCaption,
    credit: chrome.cardCredit,
    creditUrl: chrome.cardCreditUrl,
    // BACKLOG-0503 — in the feature layout, under a tag with its lightbox on, the cover opens
    // the bare original (the serve path's un-resized file, the gallery zoom's `data-zoom-src`):
    // the largest the library holds, drawn no larger than its own pixels by the zoom's CSS.
    zoomSrc: feature && lightbox ? mediaSrc(id) : null,
  };
}

// The blog claims a page whose parent pillar MOUNTS it (module_key "blog", the backend's
// MODULE_KEY), never by the pillar's slug: the author may rename `/blog` (HRH: `/portfolio`),
// and a slug claim lost every post's template and JSON-LD on the rename (BACKLOG-0501). URLs
// are built from the pillar's CURRENT slug, `page.parentSlug`.
const BLOG_MODULE_KEY = "blog";

/**
 * ADR-0041 seam — the blog CLAIMS a page iff it is a published child of the `/blog` pillar,
 * and emits one `BlogPosting` node for it. Any other page (a top-level page, a child of a
 * different pillar, the `/blog` pillar itself) is not ours → `[]`. Core calls this for every
 * page and merges; the node builder decides draft/empty (returns null → `[]` here).
 */
function blogPageJsonLd(page: ModulePageView, ctx: ModuleServerContext): object[] {
  if (page.parentModuleKey !== BLOG_MODULE_KEY) return [];
  const node = blogPostingNode({
    pillarSlug: page.parentSlug,
    postSlug: page.slug,
    title: page.title,
    status: page.status,
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
    // BLOG-06 — the real publish date. The node's `datePublished` now reads this (fallback
    // created_at) so the STRUCTURED-DATA date matches the VISIBLE post date, which the
    // post-detail template renders from the same `page.publishedAt` (AC-10.02 — no drift).
    publishedAt: page.publishedAt,
    metaDescription: page.metaDescription,
    heroMediaId: page.heroMediaId,
    coverMediaId: page.cardMediaId,
    imageCredit: page.shareImageCredit ?? null, // BACKLOG-0342
    siteName: ctx.siteName,
    siteDomain: ctx.siteDomain,
    // BLOG-07 — the email-free byline. `authorDisplayName` is the operator's
    // `{first_name, last_name}` resolved SERVER-SIDE (never their login email, Orly B-5);
    // blogPostingNode runs it through `byline.displayName`, emitting `BlogPosting.author`
    // as a `Person` with the resolved name, or falling back to the site `Organization`
    // when it is null/blank (AC-07.02/03). Replaces the former hard-`null` placeholder.
    author: page.authorDisplayName,
    authorUrl: page.authorUrl, // BACKLOG-0582: the page about the author
  });
  return node ? [node] : [];
}

/**
 * ADR-0046 §1 seam — the blog module OWNS the body of its POST pages (BLOG-10). This is the
 * ADR-0039 post-detail touchpoint: adding `pageBody` here makes Blog a body-owning module (it
 * was JSON-LD-only before), so core's existing first-non-null `moduleBodyFor` seam renders the
 * dedicated post-detail template — featured image + author/date + tags, wrapped around core's
 * rendered blocks, then Newer/Older nav — in place of the bare core page body, ZERO core change. Cesar
 * confirms the claim (per the story's ADR-0039 note).
 *
 * CLAIM PREDICATE — a child of `/blog` (the SAME `parentSlug` predicate the JSON-LD half uses,
 * one constant so the two seams never desync). A non-blog page → `null` before any I/O, so it
 * is unaffected and pays nothing; ecom claims `/shop`, so the two never collide on one page.
 * Unlike ecom there is no extension read to gate on — a post IS a core child page (no-table,
 * ADR-0040), so every child of `/blog` gets the post template. On a PUBLIC render a draft child
 * 404s in fetchPage before this runs; on an authenticated PREVIEW render a draft renders the
 * post template (its byline/date, no prev/next — a draft has no timeline slot), matching what
 * it WILL publish as (PQ-23). The BlogPosting JSON-LD still emits nothing for a draft
 * (blogPostingNode returns null) — the two halves stay consistent.
 *
 * The ONE `ctx.raw()` call is the module's only raw insert and wraps a string CORE rendered
 * and already escaped — the block body handed to us as ctx.renderedBlocks (slot stays core's,
 * ADR-0046 §4). Every dynamic chrome value goes through `ctx.html` inside buildPostBody.
 */
async function blogPageBody(
  page: ModulePageView,
  ctx: ModulePageRenderContext,
): Promise<string | null> {
  if (page.parentModuleKey !== BLOG_MODULE_KEY) return null;
  // The bounded chrome read (tags + prev/next + related) — ONE preview-aware server fetch, off
  // the mount payload (PQ-1). Fail-soft: an empty chrome still renders the post's body + byline.
  const chrome = await fetchPostChrome(ctx.apiFetch, page.slug);
  // The email-free byline (BLOG-07): the resolved display name, falling back to the site
  // Organization name — NEVER the login email (displayName has no access to one, Orly B-5).
  const byline = displayName(page.authorDisplayName, ctx.siteName);
  return buildPostBody({
    html: ctx.html,
    pillarSlug: page.parentSlug,
    byline,
    // The real publish date (BLOG-06), created_at as the null-safe fallback — never
    // updated_at. The SAME value the JSON-LD datePublished carries (AC-10.02).
    publishedAt: page.publishedAt ?? page.createdAt,
    tags: chrome.tags,
    newer: chrome.newer,
    older: chrome.older,
    // The featured lead image (small, centered) — resolved from the post's EFFECTIVE cover
    // (chrome.cardMediaId, the SAME thumbnail→hero→gallery→block source the index card shows)
    // via the same 4:5 croppedSrc; null → nothing renders. `chrome.related` is still fetched
    // (backend unchanged) but no longer rendered — the related surface was removed.
    featured: resolveFeatured(
      chrome,
      page.title,
      page.featureLayout === true,
      page.featureLightbox === true,
      page.featureVariant === "image-led",
    ),
    blocksHtml: ctx.raw(ctx.renderedBlocks),
    // BACKLOG-0403 — the feature template (the fold) iff a tag is flagged; core's answer, the
    // same one `leadListenRow` gets. Absent from an older view → the plain template.
    feature: page.featureLayout === true,
    // BACKLOG-0505 — the image-led composition; core draws the head into its slot.
    imageLed: page.featureVariant === "image-led",
  });
}

/**
 * DOD-3 Finding A seam — the whole-blog feed-discovery link for the `/blog` INDEX head
 * (BLOG-08 / AC-08.04). Core calls this for any module-mode page mounting THIS module and,
 * for the blog index, we advertise the site-wide "all posts" feed at `/rss/blog`. The
 * href + channel title live HERE (not in core): core dispatches by module_key and names no
 * module. `title` names the mount page (the feed's channel). One aggregate feed, so this
 * always returns a descriptor for a blog mount — the per-tag feeds are core's `rssAlternates`.
 */
function blogFeedAlternate(view: ModuleFeedAlternateView): ModuleFeedAlternate {
  return { href: "/rss/blog", title: `${view.title} — RSS` };
}

export const blogModule: ModuleEntry = {
  Component: BlogIndex,
  // A post is read, not chosen: its feed card's title is the link, with no separate CTA
  // (BACKLOG-0266). Without it the record's missing `cta_label` fell back to the title twice.
  feedTitleIsLink: true,
  // BLOG-09 — opt into SERVER-SIDE WINDOWING. The mount fetches one bounded page of published
  // posts from `GET /api/modules/blog/index` (newest-first, published_at) instead of receiving
  // the whole child set; BlogIndex renders the slice + `childPagesTotal`/`childPageSize`. This
  // is what keeps a large migrated blog (rockstarblends) from shipping every post to the mount.
  windowedIndex: true,
  // The index emits its own canonical (and rel prev/next): its `?tag=`/`?page=` ARE the
  // content, and core's path-only canonical would contradict it (BACKLOG-0199).
  ownsCanonical: true,
  // BACKLOG-0203 — the filtered index IS the blog's tag collection (0199 AC-5), so a core
  // `/tag/{slug}` hub whose pages are all posts of this pillar 301s here. Core asks the registry
  // for the URL and names no module; the `?tag=` spelling stays with the index that parses it.
  tagCollectionHref,
  // BACKLOG-0207 — each tag view is its own page (title, description, canonical), and a filter
  // that names no tag this blog's published posts carry is an honest 404. See blogIndexView.
  indexView: blogIndexView,
  pageJsonLd: blogPageJsonLd,
  // DOD-3 Finding A — the blog index advertises the whole-blog /rss/blog feed in its head.
  // Core dispatches this by module_key and names no module; the href lives here (see above).
  feedAlternate: blogFeedAlternate,
  // BLOG-10 (ADR-0046 §1 / ADR-0039 post-detail) — the module owns a post page's body: the
  // dedicated post-detail template renders in place of the bare core renderer for a child of
  // `/blog`. See blogPageBody. This is the line that makes Blog a body-owning module.
  pageBody: blogPageBody,
  // BACKLOG-0310 — a post's LEAD Section is its listen row: core draws the Spotify / Apple
  // Podcasts / Audible / YouTube CTAs there as icon pills in one wrapping row, on the page and
  // in the editor alike (the same predicate answers both). The look is blog-post.scss's. Same
  // claim predicate as the two seams above, so the three can never disagree about what a post is.
  //
  // BACKLOG-0403 — and only on a FEATURE post. The listen row is part of the feature template
  // (the fold is the other part), and a post is a feature post when one of its site-level tags
  // is flagged `feature_layout` (John, 2026-10-08: podcast and botanicals "get the one template,
  // the rest get core template with no overrides"). Core computes `featureLayout` from the tags
  // with the same helper it uses for the post's article class, so the row and the fold agree.
  leadListenRow: (view) => view.parentModuleKey === BLOG_MODULE_KEY && view.featureLayout,
  // BACKLOG-0503 — the feature cover's lightbox lives in `public-enhance.ts` (React-free),
  // registered by the scaffold in core's public-enhance list (ADR-0093). Not a registry field.
  // ADR-0047 (MOD-ADMIN-01) — the Posts console: the /blog pillar's admin surface.
  // Posts are managed HERE (list + create-and-navigate), not as loose pages in All
  // Pages. `adminLabel` names the pillar's second tab "Posts" (not "Module"). The
  // module-child seam supersedes the old comment below: posts are no longer authored
  // via the generic +Page flow — the console's +Post is the only creation path.
  Editor: BlogAdmin,
  adminLabel: "Posts",
  // ADR-0047 §4/§6 (MOD-ADMIN-02) — a post edits like a post: the "Page" tab becomes
  // "Post"; the tab set is the product analog WITHOUT Commerce (a post's body is authored
  // blocks, closer to a normal page). Feeds + Video are dropped. Same pattern as Ecom, one
  // calibration different (ADR-0047 §6).
  // Content LEADS a post's tab bar (John, 2026-07-28) — writing is the author's first intent,
  // the same rule core's generic page shape already follows. The settings tab ("Post") sits
  // second. Order here is nav order only; `page` stays the bare index route regardless of where
  // it appears in this list (CORE_TAB_ROUTE maps it to ""), which is why a NEW post can still
  // land on settings while an existing one opens straight into Content.
  // BACKLOG-0454 — `dated`: a post's Content tab carries its Published date (editor-tier).
  itemEditor: { noun: "Post", coreTabs: ["content", "page", "images"], dated: true },
  // BLOG-11 — the optimization-score aside. Core mounts it beside the Post editor's writing
  // surface for a blog post (a child of /blog), passing the live draft; it scores SEO+AEO and
  // points each failing check at the fix. ADVISORY only — it never gates publish, never mutates
  // content. Declared here and NOT by ecom, so it is scoped to blog posts by construction
  // (AC-11.05): a product editor shows no panel. Pure scoring lives in blog-score.ts.
  ItemAside: BlogScorePanel,
  // Read-only identity shown on the module page's Page tab (mirrors module.json).
  title: "Blog",
  summary:
    "A syndicating index of your published posts. Write each post as a normal child " +
    "page under /blog; visitors browse and filter them here by tag, and each tag has " +
    "its own RSS feed.",
};
