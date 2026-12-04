// Blog index — the /blog pillar's body surface (BLOG-04 / BLOG-09, ADR-0039 §3). A
// SERVER-WINDOWED index of the pillar's PUBLISHED child posts, rendered as album-style
// cover cards.
//
// SSR IS THE POINT (AC-BLOG04.02 / AC-09.02, Madi's "Finding-B"): the current page's posts
// come from PROPS the mount server-fetched via BLOG-09's windowed endpoint, so `childPages`
// is only THIS page's slice, not the whole set. `GET /blog` with JavaScript disabled still
// returns HTML containing that page's post titles + links + covers; an answer engine sees the
// posts, not an empty div that hydrates. Pagination links are real <a href> (Link) —
// /blog?page=2 re-runs the loader and SSRs page 2's slice with no JS.
//
// TAG NAV (change #7, 2026-07-28; ADDITIVE multi-tag): the index carries a tag nav — a centered row
// of chips on desktop (≥1024px), a "Tags" drawer on mobile. Chips are ADDITIVE and TOGGLE: each
// chip is a real `<a href>` whose target ADDS its slug to the active set (or REMOVES it when
// already active), producing `/blog?tag=a&tag=b` (repeated params). The windowed `/index` endpoint
// UNIONS them (a post shows if it carries ANY selected tag), SSR'd by core — so it works with JS
// disabled. The "All" chip clears the whole set. The tag VOCABULARY is fetched client-side
// (progressive enhancement); the filter works from the URL regardless. A SINGLE-tag view is the
// blog's INDEXABLE tag collection and self-canonicals (BACKLOG-0199 AC-5, Madi — it used to be
// noindex → canonical /blog while the `/tag/{slug}` hubs were the indexable tag pages); a
// MULTI-tag union is noindex → /blog, and a tag that names nothing is a 404 (BACKLOG-0207); see
// `blogIndexHead` and `blogIndexView`. A core `/tag/{slug}` hub whose pages are all posts of this blog now 301s here
// (BACKLOG-0203, via the module's `tagCollectionHref`).
// Byline (Orly B-5): the index carries NO per-post byline, and its JSON-LD publisher is the
// Organization NAME, never Page.author.
import { Link, useRouteLoaderData, useSearchParams } from "react-router";

import { IndexPager } from "../../components/primitives/IndexPager";
import { Pointer } from "../../components/primitives/Pointer";
import type { ModuleComponentProps, ModuleNavTag as NavTag } from "../types";
import {
  activeTagsFrom,
  blogIndexHead,
  chipLeadsToUnion,
  clampPage,
  formatIndexDate,
  indexHref,
  isTagActive,
  postPath,
  tagHref,
  type IndexPost,
  emptyIndexCopy,
  focalPosition,
  leadSetting,
  leadsWithCard,
} from "./blog-index";
import { blogIndexJsonLd } from "./blog-jsonld";
import { serializeJsonLd } from "../../lib/jsonld/serialize";
import {
  CROP_WIDTHS,
  SQUARE_CROP_ASPECT,
  VIDEO_COVER_WIDTHS,
  croppedSrc,
  responsiveSrc,
} from "../../lib/media-url";
import styles from "./BlogIndex.module.scss";
import { BREAKPOINT_DESKTOP } from "../../lib/breakpoints";


// SQUARE since 2026-09-21 (BACKLOG-0179, John: "all images are 1:1 that we use for cover and
// above the fold") — the blog's tile and the post's fold cover share one shape.
// The two renditions the backend produces (media-url.CROP_WIDTHS): 400 is the 1x cover,
// 900 the retina source for the same slot. Mirrors the album pillar grid so the blog index
// and the album index request the SAME renditions.
const [CARD_WIDTH_1X, CARD_WIDTH_2X] = CROP_WIDTHS;
// The cover slot's rendered width. Below the desktop breakpoint the card is a horizontal ROW
// (BlogIndex.module.scss, adopted from the album pillar grid) whose cover is a fixed 60px
// thumbnail, not a full-width tile — so the slot is 60px there, matching the album grid's own
// CARD_SIZES. Above the breakpoint it is the ~400px desktop grid track
// (repeat(auto-fill, minmax(280px, 1fr))). Over-declaring is the safe direction; hinting 60px
// below desktop stops the browser fetching the 900w rendition for a thumbnail (BP-3/PQ-3), the
// exact over-fetch the album grid was corrected for.
const COVER_SIZES = `(max-width: ${BREAKPOINT_DESKTOP - 0.02}px) 60px, 400px`; // 1023.98, the SCSS twin
// The lead card's cover (BACKLOG-0564, 0577): min(55%, 560px) of the row at desktop, so 560px is
// its largest slot, and 1120 device pixels at 2x. A crop stops at 900w (CROP_VARIANT_WIDTHS), so
// the lead asks for the UNCROPPED 600/900/1600 ladder and frames it with object-fit and the focal
// point instead: 1600w covers the slot at 2x.
const LEAD_SIZES = `(max-width: ${BREAKPOINT_DESKTOP - 0.02}px) 60px, 560px`;
const LEAD_WIDTHS = VIDEO_COVER_WIDTHS;

export function BlogIndex({
  pageSlug,
  childPages,
  childPagesTotal,
  childPageSize,
  siteName,
  siteDomain,
  childNavTags,
}: ModuleComponentProps) {
  const [params] = useSearchParams();
  // BACKLOG-0577 — the site's blog lead card setting, from the root loader's site settings.
  const leadCardSetting = leadSetting(useRouteLoaderData("root"));
  const pageParam = params.get("page");
  // The active tag SET comes from the URL's repeated `?tag=` values (the ADDITIVE/OR filter),
  // available at SSR via useSearchParams — so every active chip is highlighted in the server HTML,
  // not only after hydrate. The FILTERED (union) slice itself is already the SSR props (core
  // forwarded every `?tag=` to the windowed /index fetch). De-duped, empties dropped, order kept.
  const activeTags = activeTagsFrom(params.getAll("tag"));

  // The displayed set + its window — always the loader's SSR slice (props), which is the
  // FILTERED set when `?tag=` is present (core server-filters it). The window is the backend's
  // (childPageSize); the count derives from the windowed total (also filtered).
  const posts: IndexPost[] = childPages;
  const total = childPagesTotal ?? childPages.length;
  const pageSize =
    childPageSize && childPageSize > 0 ? childPageSize : Math.max(1, childPages.length);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = clampPage(pageParam, pageCount);

  // The tag nav's vocabulary (BACKLOG-0199): THIS BLOG's own posts' tags, most-used first,
  // relayed by core from the module's windowed `/index` (`nav_tags`) — so it is in the SERVER
  // HTML, works with JS off, and can never contain a tag no post carries. It used to be a
  // client fetch of `GET /api/tags`, the whole SITE vocabulary: 26 chips on Rockstar,
  // including `home-shop` (a feed tag) and every product tag.
  // A chip for a tag with no published posts would lead to a 404 (BACKLOG-0207), so none is
  // drawn. The endpoint already counts published posts only; this holds the line if it changes.
  const tags: NavTag[] = (childNavTags ?? []).filter((t) => t.count > 0);

  // ── Head: canonical + robots + rel prev/next (React 19 hoists these <link>/<meta> into <head>).
  //    The unfiltered index and a SINGLE-tag view self-canonical (page 2 to itself, NOT page 1)
  //    with rel prev/next from the windowed total (AC-BLOG04.07 / AC-09.05, BACKLOG-0199 AC-5).
  //    A MULTI-tag union view is noindex,follow → canonical to the bare index (BACKLOG-0207).
  //    A tag that names nothing never gets here: the loader answered 404. Pure → blogIndexHead.
  const { canonicalUrl, robotsNoindex, prevUrl, nextUrl, emitJsonLd } = blogIndexHead({
    pageSlug,
    siteDomain,
    currentPage,
    pageCount,
    activeTags,
  });

  // Index JSON-LD only on the indexable (unfiltered) view (AC-BLOG04.05). The builder returns a
  // node object; the shared serializeJsonLd owns the `<`-escape.
  const jsonLd = emitJsonLd
    ? serializeJsonLd(
        blogIndexJsonLd({
          pageSlug,
          indexTitle: siteName ? `${siteName} • Blog` : "Blog",
          siteName: siteName || "",
          siteDomain,
          posts,
        }),
      )
    : null;

  // The pager keeps the FILTER (BACKLOG-0199 AC-4): page 2 of `?tag=podcast` is page 2 of the
  // podcast posts. The href used to be `?page=N` alone, which dropped every `?tag=` and sent a
  // filtered reader back to page 2 of the unfiltered set — with a page count from the filtered
  // total, so the last pages 404'd into an empty grid.
  const pageHref = (n: number): string => indexHref(pageSlug, activeTags, n);

  return (
    <section className={styles.index} aria-label="Blog posts">
      {/* Head metadata — React 19 hoists these to <head>. */}
      <link rel="canonical" href={canonicalUrl} />
      {robotsNoindex ? <meta name="robots" content="noindex,follow" /> : null}
      {prevUrl ? <link rel="prev" href={prevUrl} /> : null}
      {nextUrl ? <link rel="next" href={nextUrl} /> : null}
      {jsonLd ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      ) : null}

      {/* The tag nav — below core's page title (h1), above the grid (PQ-9 top = content).
          Desktop: a centered chip row. Mobile: a "Tags" drawer. One vocabulary, split in CSS. */}
      <TagNav pageSlug={pageSlug} tags={tags} activeTags={activeTags} />

      <Results
        posts={posts}
        pageSlug={pageSlug}
        activeTags={activeTags}
        lead={leadsWithCard(leadCardSetting, currentPage)}
      />

      <IndexPager
        label="Blog pages"
        currentPage={currentPage}
        pageCount={pageCount}
        hrefFor={pageHref}
        prev="← Newer"
        next="Older →"
        prevLabel="Newer posts"
        nextLabel="Older posts"
      />
    </section>
  );
}

/**
 * The index TAG NAV — one row of chips, ONE presentation at every width (BACKLOG-0199).
 *
 * The vocabulary is the blog's OWN posts' tags (`childNavTags`, from the module's windowed
 * `/index`), so it is small — four or five terms, not the site's twenty-six — and in the server
 * HTML. That is what made one presentation possible: the chips WRAP on a phone instead of
 * hiding behind a "Tags" drawer, so a reader always sees every group and can always see which
 * one is active (John, 2026-09-22: "do not collapse 4 tags on mobile"; "you can't see what
 * you've got on mobile"). The drawer, its dialog, its focus-trap and its second copy of the
 * link list are gone — a phone reader had to open a modal to learn what the filter was set to.
 *
 * Each chip is a real `<a href>` that TOGGLES its slug in the additive set (`?tag=a&tag=b`) and
 * SERVER-filters the union, so the filter works with JS disabled. An active chip projects by
 * contrast (PQ-11 — stronger ink and a hairline fill, never a new hue) and carries
 * `aria-current`; the "All" chip clears the set and is active when nothing is filtered.
 */
function TagNav({
  pageSlug,
  tags,
  activeTags,
}: {
  pageSlug: string;
  tags: NavTag[];
  activeTags: string[];
}) {
  const chip = (slug: string, name: string) => {
    const active = isTagActive(slug, activeTags);
    return (
      <li key={slug || "__all"}>
        <Link
          to={tagHref(pageSlug, slug, activeTags)}
          className={active ? `${styles.chip} ${styles.chipActive}` : styles.chip}
          aria-current={active ? "true" : undefined}
          // A chip that would open a two-or-more-tag union view is nofollow (BACKLOG-0207): the
          // view is noindex and canonical to /blog, and tags² × pages of them is what a crawler
          // would otherwise walk. Chips to a single-tag collection stay followable.
          rel={chipLeadsToUnion(slug, activeTags) ? "nofollow" : undefined}
          preventScrollReset
          viewTransition
        >
          {name}
        </Link>
      </li>
    );
  };

  // No vocabulary (a blog whose posts carry no tags) → no nav at all, rather than a lone "All"
  // chip that filters nothing (PQ-5).
  if (tags.length === 0) return null;

  return (
    <div className={styles.tagnav}>
      <nav className={styles.chips} aria-label="Filter posts by tag">
        <ul>
          {chip("", "All")}
          {tags.map((t) => chip(t.slug, t.name))}
        </ul>
      </nav>
    </div>
  );
}

function Results({
  posts,
  pageSlug,
  activeTags,
  lead,
}: {
  posts: IndexPost[];
  pageSlug: string;
  activeTags: string[];
  lead: boolean;
}) {
  if (posts.length === 0) {
    // TWO EMPTY STATES, NOT ONE (BACKLOG-0014, PQ-5). A filter that matches nothing is a fact
    // about the FILTER; "never published anything" is a fact about the blog, and saying the
    // second when the first is true makes a client's site look abandoned. The way back is a
    // real link (the same clear the "All" chip offers), so it holds with JS off — the filter
    // is server-rendered from the URL, and so is this.
    const copy = emptyIndexCopy(activeTags);
    if (copy.kind === "no-match") {
      return (
        <p className={styles.state} data-testid="blog-no-match">
          {copy.text} <Link to={tagHref(pageSlug, "", activeTags)}>Show all posts</Link>
        </p>
      );
    }
    return <p className={styles.state}>{copy.text}</p>;
  }
  return (
    <ul className={styles.list}>
      {posts.map((post, i) => (
        <li key={post.slug} className={lead && i === 0 ? styles.lead : undefined}>
          <PostCard post={post} pageSlug={pageSlug} lead={lead && i === 0} />
        </li>
      ))}
    </ul>
  );
}

/**
 * One album-style post card. Two presentations off ONE markup, split purely in CSS
 * (BlogIndex.module.scss) — this is a responsive addition, not a replacement:
 *
 *   • DESKTOP (≥1024px): the album pillar-grid card at full parity (ALBUM-05, 2026-07-28) —
 *     thumbnail-scale tiles (150–190px) flowing from the row start, a 4:5 cover on top, the
 *     headline + date + the ► forward Pointer beneath. Every card in a row is the SAME height
 *     (the cover absorbs the slack), and a coverless post gets the typographic name-cover.
 *   • BELOW DESKTOP: the album nav's mobile row (page-view / pillar-slot, app.scss below-desktop)
 *     adopted verbatim — a small fixed 4:5 thumbnail LEFT, the headline + date as the text block
 *     in the middle, and the ► forward Pointer (ADR-0019, the one mark that means "next"
 *     everywhere) at the RIGHT, with a hairline divider between rows. A list is the useful shape
 *     for secondary navigation in a narrow column: scanned line by line, not looked at as art.
 *
 * The cover is SERVER-RENDERED (the `<img>` is in the SSR HTML, no client-only pop-in) via core's
 * `croppedSrc` — the SAME `/api/media/{id}?w&ar=4x5` route the album grid uses. React escapes the
 * src/srcSet, so no manual escapeHtml is needed here (unlike the string-building pillar grid), and
 * the media id is never dropped into a CSS `url()` sink.
 *
 * HONEST FALLBACK (PQ-5): a post that resolved NO cover (`cardMediaId` null) renders the
 * TYPOGRAPHIC name-cover — the album grid's no-image rung, the title set large as its own cover
 * art (`styles.coverType`, aria-hidden) — never a broken image and never a blank box.
 *
 * EXCERPT (Nathan/Jony, 2026-07-27): the album row shows a one-line description; the blog index
 * deliberately front-loads only headline + date (the windowed IndexPost carries no
 * meta_description — token budget, PQ-1), so the row's second line is the DATE (the blog's
 * natural second line), not a description. Parity on that line would need meta_description on the
 * generic ModuleChildPage `/index` projection — a core-field change, flagged as a follow-up for
 * Angela/Cesar, deliberately NOT added here.
 *
 * A11Y: the cover links to the post (so clicking the image navigates — the expected pointer
 * behaviour, PQ-10) with `alt` set to the post title, but the cover link is `aria-hidden` +
 * removed from the tab order — the visible headline link is the ONE accessible link to the post,
 * so a screen reader / keyboard user hears the post name once, not twice. The Pointer is
 * decorative by construction (aria-hidden, ADR-0019): it signifies "forward" without adding a
 * second link or a stray "right pointing triangle" between the title and the row.
 */
function PostCard({
  post,
  pageSlug,
  lead = false,
}: {
  post: IndexPost;
  pageSlug: string;
  lead?: boolean;
}) {
  const to = postPath(pageSlug, post.slug);
  const cover = post.cardMediaId;
  // BACKLOG-0564 (BL1), a site setting since 0577: the newest post leads page 1 as a wide card at
  // desktop (the list is newest first, PQ-29), on the uncropped ladder (LEAD_WIDTHS, above).
  return (
    <article className={styles.card}>
      {/* The cover slot is ALWAYS present (album parity): a photograph when the post resolved a
          cover, otherwise the typographic name-cover — the album grid's no-image rung — never a
          blank box. The cover link is aria-hidden + out of tab order; the headline link below is
          the ONE accessible link to the post, so a screen reader hears the name once. */}
      <div className={styles.cover} aria-hidden="true">
        {cover ? (
          lead ? (
            <img
              className={styles.coverImg}
              src={responsiveSrc(cover, LEAD_WIDTHS[1])}
              srcSet={LEAD_WIDTHS.map((w) => `${responsiveSrc(cover, w)} ${w}w`).join(", ")}
              sizes={LEAD_SIZES}
              style={{ objectPosition: focalPosition(post.cardFocalX, post.cardFocalY) }}
              alt=""
              loading="lazy"
              decoding="async"
            />
          ) : (
            <img
              className={styles.coverImg}
              src={croppedSrc(cover, CARD_WIDTH_1X, post.cardFocalX, post.cardFocalY, SQUARE_CROP_ASPECT)}
              srcSet={
                `${croppedSrc(cover, CARD_WIDTH_1X, post.cardFocalX, post.cardFocalY, SQUARE_CROP_ASPECT)} ${CARD_WIDTH_1X}w, ` +
                `${croppedSrc(cover, CARD_WIDTH_2X, post.cardFocalX, post.cardFocalY, SQUARE_CROP_ASPECT)} ${CARD_WIDTH_2X}w`
              }
              sizes={COVER_SIZES}
              alt=""
              loading="lazy"
              decoding="async"
            />
          )
        ) : (
          <span className={styles.coverType} aria-hidden="true">
            {post.title}
          </span>
        )}
      </div>
      <div className={styles.body}>
        <div className={styles.text}>
          {/* `tlr-blog-card-title` is the STABLE hook a site layer styles (the module class is
              hashed) — Rockstar sets its tiles in the body face, bold (John, 2026-09-21). */}
          <h2 className={`${styles.title} tlr-blog-card-title`}>
            <Link to={to} viewTransition>
              {post.title}
            </Link>
          </h2>
          <time className={styles.date} dateTime={post.publishedAt ?? post.createdAt}>
            {formatIndexDate(post.publishedAt ?? post.createdAt)}
          </time>
        </div>
        {/* Forward Pointer — the "next" mark, now on EVERY card (desktop tile + below-desktop row).
            Its own column at the row's end. Decorative (aria-hidden inside Pointer); the headline
            link carries the semantics. */}
        <Pointer direction="right" className={styles.arrow} />
      </div>
    </article>
  );
}
