// The dedicated blog POST-DETAIL template (BLOG-10) — the body a published child of `/blog`
// renders through the ADR-0046 §1 `pageBody` seam, in place of the bare core renderer. It is
// the post analog of ecom's product-template.ts: a post is a CORE child page rendered by
// core's server pipeline, and the seam core exposes to OWN such a page's body is
// `pageBody: (view, ctx) => Promise<string | null>` — an HTML string. So this file emits HTML
// text, not JSX.
//
// ─────────────────────────────────────────────────────────────────────────────
// SECURITY — the ADR-0046 §4 trust boundary (restated where applied, per the security-domain
// comment override):
//
//   EVERY dynamic value below (byline, date, tag names, neighbour/related titles + slugs) is
//   interpolated through the `html` tagged template core hands us on the render context. That
//   tag escapes every `${}` with the SAME primitive `renderSection` uses (lib/html-escape) —
//   one escaper, so the module and block render boundaries cannot drift. There is NO
//   hand-concatenated dynamic value: the only `+`/`join` here joins fragments THEMSELVES
//   produced by `html`. A `pageBody` string built without `html` is a review-blocking finding
//   (Orly, DOD-3 security axis).
//
//   The ONE `RawHtmlValue` input (`blocksHtml`) is CORE-RENDERED and already escaped by core
//   (assembleBlocksBody + renderSection). It arrives pre-marked by `ctx.raw()` at the seam
//   entry (index.ts) — the single raw call site in this template.
// ─────────────────────────────────────────────────────────────────────────────
//
// ZERO CORE IMPORTS (the product-template.ts posture): the escaping tag and the pre-rendered
// block body are passed IN and their types mirrored structurally, so the composition
// unit-tests standalone and the module→core coupling stays at the seam entry.

import { postPath } from "./blog-index";
import type { PostLink, PostTag } from "./blog-post-chrome";

/** Structural mirror of core's `ModulePageRenderContext['html']` (ADR-0046 §1). */
export type HtmlTag = (strings: TemplateStringsArray, ...values: unknown[]) => string;

/** Structural mirror of core's `ModuleRawHtml` (ADR-0046 §4) — a core-produced, already
 *  escaped string. `html` inserts one verbatim; nothing else in this file may. */
export interface RawHtmlValue {
  readonly __tlrRaw: string;
}

/**
 * The post's FEATURED image (the small, centered lead image shown directly under core's h1).
 * The `src`/`srcSet` are already-built serve URLs (core's `croppedSrc` — the SAME 4:5 resolver
 * the index card cover uses), computed at the seam entry (index.ts) so THIS file stays
 * core-import-free and unit-tests standalone. `null` → no image resolved → nothing renders
 * (honest, never a broken image — PQ-5). All four fields flow through `ctx.html`, so the URLs
 * are attribute-escaped like every other dynamic value (the `&` in `?w=…&ar=…` becomes `&amp;`,
 * which is correct inside an HTML attribute).
 */
export interface FeaturedImage {
  src: string;
  srcSet: string;
  sizes: string;
  alt: string;
  /** The cover's intrinsic pixels when the fold can reserve its real box (BACKLOG-0204 — the
   *  seam entry decides; see index.ts `reservableSize`), else null → today's markup exactly. */
  size?: { width: number; height: number } | null;
  /** BACKLOG-0342 — the picture's caption and credit (and the credit's link), from the library;
   *  absent → no <figcaption> at all (honest-empty, PQ-5). */
  caption?: string | null;
  credit?: string | null;
  creditUrl?: string | null;
  /** BACKLOG-0503 — the largest file the library holds for the cover (the bare original, the
   *  gallery zoom's rule), set only when the post's feature tag has its lightbox on. Present →
   *  the picture is a button that opens it in the house lightbox; absent → today's markup. */
  zoomSrc?: string | null;
}

/**
 * The credit's link, or null (BACKLOG-0342): `https://`, a site path or a `#fragment` (the server's
 * allow-list, cold review N5), never `//host` or any other scheme. The server checks it on PATCH (safe_href); this re-checks it where it becomes an
 * attribute, because an import writes the column raw.
 */
export function safeCreditHref(url: string | null | undefined): string | null {
  const v = (url ?? "").trim();
  if (/^https:\/\/[^\s]+$/.test(v)) return v; // case as the server allows it (Orly, F2)
  if (/^#[^\s]+$/.test(v)) return v;
  if (v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/\\") && !/\s/.test(v)) return v;
  return null;
}

/** The cover's <figcaption>: caption, then credit (linked when its link is safe), or "". */
function featuredCaption(html: HtmlTag, featured: FeaturedImage): string {
  const caption = (featured.caption ?? "").trim();
  const credit = (featured.credit ?? "").trim();
  if (!caption && !credit) return "";
  const href = credit ? safeCreditHref(featured.creditUrl) : null;
  const creditHtml = !credit
    ? ""
    : href?.startsWith("https://")
      ? html`<span class="tlr-post-featured-credit"><a href="${href}" target="_blank" rel="noopener noreferrer">${credit}</a></span>`
      : href
        ? html`<span class="tlr-post-featured-credit"><a href="${href}">${credit}</a></span>`
        : html`<span class="tlr-post-featured-credit">${credit}</span>`;
  const captionHtml = caption ? html`<span class="tlr-post-featured-text">${caption}</span>` : "";
  // A plain literal on purpose, and the only one: it JOINS two strings `html` already escaped and
  // interpolates nothing of its own. Any value added here goes through `html` first (cold review N8).
  return `<figcaption class="tlr-post-featured-caption">${captionHtml}${creditHtml}</figcaption>`;
}

export interface PostBodyInput {
  /** Core's auto-escaping tagged template (ctx.html). */
  html: HtmlTag;
  /** The blog pillar slug ('blog') — roots the neighbour post URLs. */
  pillarSlug: string;
  /** The resolved, email-free byline NAME (BLOG-07's `byline.displayName`, already falling
   *  back to the site/Organization name). Never an email — the resolver has no access to one. */
  byline: string;
  /** The post's publish date — ISO-8601 (published_at ?? created_at). Rendered human, with
   *  the raw ISO in `<time datetime>`; the SAME value a module's `datePublished` JSON-LD
   *  carries, so the visible date and the structured-data date match (AC-10.02). */
  publishedAt: string;
  /** The post's core tags → `/{pillar}?tag={slug}` links back to the filtered index (AC-10.03,
   *  BACKLOG-0199 AC-5). Empty → no tag row. */
  tags: PostTag[];
  /** The nearer, MORE-RECENT published sibling, or null at the newest end (AC-10.04). */
  newer: PostLink | null;
  /** The nearer, OLDER published sibling, or null at the oldest end (AC-10.04). */
  older: PostLink | null;
  /** The post's featured lead image (small, centered, under the title), or null → none. */
  featured: FeaturedImage | null;
  /**
   * The authored block body, assembled + escaped by CORE and handed as ctx.renderedBlocks,
   * pre-marked with ctx.raw(). We PLACE it; we never re-render or re-parse blocks (ADR-0046
   * §1). Null only in the degenerate empty-body case.
   */
  blocksHtml: RawHtmlValue | null;
  /**
   * BACKLOG-0403 — a FEATURE post: one of its site-level tags is flagged `feature_layout`
   * (podcast and botanicals on RSB). True → the article carries `tlr-post--feature`, which is
   * what scopes the desktop fold and the listen row's left alignment in blog-post.scss. False /
   * absent → no class, and the post renders core's template with no blog fold overrides (John,
   * 2026-10-08: "the rest get core template with no overrides").
   */
  feature?: boolean;
  /**
   * BACKLOG-0505 — the feature layout's IMAGE-LED composition (a tag's `feature_variant`): the
   * cover takes the larger column, the page head, byline and lead sit beside it, every later
   * block runs below. Read only with `feature`; absent or false → today's fold, byte for byte.
   */
  imageLed?: boolean;
}

/**
 * BACKLOG-0505 — where core draws the page head (eyebrow, the one h1, subtitle) inside an
 * image-led post: core's `PAGE_HEAD_SLOT` (lib/page-head-slot), restated here so this file stays
 * core-import-free; `blog-post-body.test.ts` pins the two equal. A static literal, never data,
 * and the one fragment here not produced by `html` (escaping it would turn the marker into text).
 */
export const POST_HEAD_SLOT = "<!--tlr:page-head-->";

/** Human-format an ISO date for the visible byline line. SSR runs in node with no request
 *  locale, so the default locale is deterministic per build; the machine-readable value lives
 *  in `<time datetime>` (below), which is locale-free. An unparseable value degrades to "" —
 *  the `<time>` still carries the raw attribute, never "Invalid Date" on screen (PQ-5). */
export function formatPostDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

/**
 * The FEATURED image — the post's lead image, small + centered, directly under core's `h1`
 * (top-of-screen stays CONTENT, PQ-9). `null` featured → NOTHING renders (honest-empty, PQ-5:
 * a post with no cover shows no broken image, no empty frame). `<figure>` is the semantic
 * wrapper for a lead illustration; the centering + small cap live in the scss (no negative
 * margins — the column owns the measure). The src/srcSet/sizes/alt all pass through `html`,
 * so the serve URLs are attribute-escaped exactly like every other dynamic value here.
 */
export function renderPostFeatured(html: HtmlTag, featured: FeaturedImage | null): string {
  if (!featured) return "";
  // FIRST PAINT IS THE FINAL BOX (BACKLOG-0204). The cover shows the whole picture at its own
  // shape (`width: auto; height: auto`), so until its bytes arrive the browser has nothing to
  // size it by: it laid out 0px tall and the whole post body dropped by the cover's height
  // when it decoded — 0.161 CLS on rockstarblends.com in 2 runs of 3, 0.309 on every local
  // run (the run it missed was the one where the image beat the first layout). The intrinsic
  // pair is written twice:
  //   - `width`/`height` attributes on the <img>: the standard hint, and what Lighthouse's
  //     unsized-image audit reads. On their own they do NOT reserve this box — the stylesheet's
  //     `width: auto` outranks the presentational width, and an unloaded auto-width image is
  //     0 x 0 (measured in Chrome, every aspect tried);
  //   - `--tlr-cover-w/-h` custom properties, which `.tlr-post-featured-img` turns into the
  //     exact width and aspect the loaded picture takes (the same move app.scss makes for a
  //     "whole image" Image block with `--tlr-image-w/-h`). They sit on the <figure> and the
  //     <img> inherits them, because the caption reads them too: it wraps at the picture's
  //     width, centred under it (BACKLOG-0377).
  // Both are integers by construction (normalizePostChrome admits only positive safe
  // integers) and still pass through `html`, so the attribute boundary is the same one every
  // other value here crosses. No size → exactly the markup the fold had before.
  const size = featured.size ?? null;
  if (!size) {
    return html`<figure class="tlr-post-featured">` + zoomable(html, featured, html`<img class="tlr-post-featured-img" src="${featured.src}" srcset="${featured.srcSet}" sizes="${featured.sizes}" alt="${featured.alt}" decoding="async" />`) + featuredCaption(html, featured) + "</figure>";
  }
  const w = String(size.width);
  const h = String(size.height);
  return html`<figure class="tlr-post-featured" style="--tlr-cover-w: ${w}; --tlr-cover-h: ${h}">` + zoomable(html, featured, html`<img class="tlr-post-featured-img" src="${featured.src}" srcset="${featured.srcSet}" sizes="${featured.sizes}" width="${w}" height="${h}" alt="${featured.alt}" decoding="async" />`) + featuredCaption(html, featured) + "</figure>";
}

/** The accessible name of the cover's lightbox control (BACKLOG-0503): what it does, then the
 *  picture's own description. No dash in it (PQ-34). */
export function enlargeLabel(alt: string): string {
  const subject = alt.trim();
  return subject ? `Enlarge: ${subject}` : "Enlarge the cover";
}

/**
 * BACKLOG-0503 — the cover as a control: a real `<button>` around the picture, which the blog's
 * public enhancer (cover-zoom.ts) opens in the house lightbox at `data-zoom-src`. Without a
 * zoom source the picture is returned as it came, so a post whose tag has the lightbox off (or a
 * post outside the feature layout, which never gets one) renders byte for byte as before.
 *
 * A button, not a link to the file: the lightbox is the destination, and without the enhancer
 * (a script that failed to load) a dead button is honest where a link would leave the page for
 * a bare image file. The <img> keeps every attribute and class it had, so its reserved box
 * (`--tlr-cover-w/-h`, inherited through the button) is the same box.
 */
function zoomable(html: HtmlTag, featured: FeaturedImage, img: string): string {
  const src = (featured.zoomSrc ?? "").trim();
  if (!src) return img;
  // Joins the escaped open tag, the escaped <img> and a static close: nothing raw of its own.
  return html`<button type="button" class="tlr-post-featured-zoom" aria-haspopup="dialog" aria-label="${enlargeLabel(featured.alt)}" data-zoom-src="${src}">` + img + "</button>";
}

/**
 * The post META line — author NAME + date on ONE centered line, directly under the featured
 * image (the title is core's `h1`, like ecom slot 1: no second `h1` here). Top-of-screen stays
 * CONTENT (PQ-9). NO "By" (the name IS the byline — data-ink, Tufte); a subtle middot separates
 * the two facts. Both values through `html`; the machine-readable ISO is the `<time datetime>`
 * attribute, the human string its text. Centering lives in the scss.
 */
export function renderPostMeta(html: HtmlTag, byline: string, publishedAt: string): string {
  const human = formatPostDate(publishedAt);
  // COMPOSITION RULE (product-template.ts): combine `html`-produced fragments by
  // CONCATENATION, never by interpolating one into another `html` template — a `${}` interpolation
  // ESCAPES its value, so nesting a fragment would double-escape its own markup. The byline always
  // resolves to a non-empty name (displayName falls back to the site name), so the name is always
  // honest. The date is a separate fragment appended only when there is a human string, with a
  // decorative middot separator (aria-hidden — it is punctuation, not content, PQ-6).
  const bylineNode = html`<p class="tlr-post-meta"><span class="tlr-post-byline">${byline}</span>`;
  const dateNode = human
    ? html` <span class="tlr-post-meta-sep" aria-hidden="true">·</span> <time class="tlr-post-date" datetime="${publishedAt}">${human}</time>`
    : "";
  return bylineNode + dateNode + `</p>`;
}

/**
 * The post's TAG row — each tag a link BACK TO THE BLOG, filtered by that tag
 * (`/{pillar}?tag={slug}`), at every width (BACKLOG-0199 AC-5, John 2026-09-22: "clicking the
 * tag … will put us on the blog home page filtered by that tag with correct pagination").
 *
 * It used to link to the core `/tag/{slug}` hub — a second, differently-shaped list of the same
 * posts, outside the blog, with no tag nav and no way back. The hub route still serves non-blog
 * pages; the blog simply stops sending readers out of itself. The mobile "Tags" drawer that
 * duplicated this row is gone with it: a post carries one to three tags, which fit.
 *
 * Honest-empty: no tags → NOTHING renders (no empty "Tags" heading, no bare list). A real
 * `<nav>` of real `<a href>` so the links are keyboard + pointer reachable with no JS.
 */
export function renderPostTags(html: HtmlTag, pillarSlug: string, tags: PostTag[]): string {
  if (tags.length === 0) return "";
  // The nav arrow is STATIC template text (no `${}`), so `html` leaves it verbatim while still
  // escaping the slug + name interpolations — the security boundary is untouched (only dynamic
  // values are escaped; the fixed SVG markup is not a dynamic value).
  const items = tags
    .map(
      (t) =>
        html`<li><a class="tlr-post-tag" href="/${pillarSlug}?tag=${t.slug}">${t.name}<svg class="tlr-post-tag-arrow" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false" style="transform:rotate(-45deg)"><path d="M5 4.13 L5 11.87 L14 8 Z" fill="currentColor"/></svg></a></li>`,
    )
    .join("");
  // The interpolated slug is escaped by `html`; joining `html`-produced <li> fragments is the
  // same composition renderSection uses (parts.join("")).
  return (
    html`<nav class="tlr-post-tags" aria-label="Post tags"><ul>` + items + `</ul></nav>`
  );
}

export function renderPostNav(
  html: HtmlTag,
  pillarSlug: string,
  newer: PostLink | null,
  older: PostLink | null,
): string {
  if (!newer && !older) return "";
  // The VISIBLE label is now just the DIRECTION — "Newer" / "Older" — in the utility voice
  // (uppercase Roboto Condensed, styled in the scss), with the direction arrow the pager uses.
  // The post title is dropped from the visible label but preserved for assistive tech on
  // `aria-label` ("Newer post: {title}", PQ-6), so a screen-reader user still hears WHICH post
  // each link leads to. The arrows are decorative (aria-hidden); each cell is emitted only when
  // its neighbour exists, the missing side leaving a spacer so the present side keeps its edge.
  const newerCell = newer
    ? html`<a class="tlr-post-nav-link tlr-post-nav-prev" rel="prev" href="${postPath(pillarSlug, newer.slug)}" aria-label="Newer post: ${newer.title}"><span class="tlr-post-nav-arrow" aria-hidden="true">←</span><span class="tlr-post-nav-dir">Newer</span></a>`
    : `<span class="tlr-post-nav-spacer"></span>`;
  const olderCell = older
    ? html`<a class="tlr-post-nav-link tlr-post-nav-next" rel="next" href="${postPath(pillarSlug, older.slug)}" aria-label="Older post: ${older.title}"><span class="tlr-post-nav-dir">Older</span><span class="tlr-post-nav-arrow" aria-hidden="true">→</span></a>`
    : `<span class="tlr-post-nav-spacer"></span>`;
  return (
    `<nav class="tlr-post-nav" aria-label="More posts">` + newerCell + olderCell + `</nav>`
  );
}

/**
 * Compose the post-detail body, top to bottom (AC-10.01). The order is STRUCTURAL — the
 * template, not an editor control, owns it, so every post reads the same:
 *
 *   1  title      → the CORE page `h1` (not emitted here — a second h1 is the double-h1 defect).
 *   2  featured   → the small centered lead image, directly under the title (honest-empty: none
 *                   resolved → nothing). Top-of-screen stays content (PQ-9).
 *   3  meta       → author name + human date, ONE centered line under the featured image.
 *   4  tags       → the post's core tags as `/{pillar}?tag={slug}` links, centered (honest-empty).
 *   5  body       → core's rendered blocks, placed verbatim (ctx.raw at the seam entry).
 *   6  prev/next  → adjacent published posts, "Newer"/"Older", real hrefs, no dead links.
 *
 * Related-by-tag was removed (2026-07-28): the post-detail surface front-loads the post itself,
 * and tag-based discovery lives in the filtered blog index the centered tag row links to.
 */
export function buildPostBody(input: PostBodyInput): string {
  const { html, pillarSlug, byline, publishedAt, tags, newer, older, featured, blocksHtml } =
    input;

  // 1 — core's h1. Nothing emitted.
  const featuredImg = renderPostFeatured(html, featured);
  const meta = renderPostMeta(html, byline, publishedAt);
  // ONE tag row at every width (BACKLOG-0199), each tag a way back into the blog filtered by
  // it. The mobile drawer that carried a second copy of this list is gone.
  const tagRow = renderPostTags(html, pillarSlug, tags);
  // 5 — the authored body, placed verbatim inside the article. Empty body → the <article>
  // still opens (structural rhythm), but carries no empty frame (`.tlr-post-body:empty` is
  // display:none in the scss) — the honest-empty posture ecom slot 5 uses.
  const authored = blocksHtml && blocksHtml.__tlrRaw.trim() ? blocksHtml : null;
  const body = html`<div class="tlr-post-body">${authored}</div>`;
  const nav = renderPostNav(html, pillarSlug, newer, older);

  // <article> is the post's sectioning root; core's <h1> sits just above it (outside), so the
  // article's accessible name is the page title without a duplicated heading. Fragments were
  // each produced by `html` (or are static markup) — joining them is joining escaped output.
  // `tlr-layout-wide`: the post's FOLD lays things out left and right (BACKLOG-0179 — the
  // 400px square cover on the right; the byline, tags, the lead section's summary + listen
  // links and the TOC on the left), so the page column opens to the content width; the
  // Sections below keep the reading measure inside it (app.scss's own rule).
  //
  // DOM ORDER IS THE PHONE ORDER (John's rule on the ticket): h1 (core's, above), byline/date,
  // cover, body, then the TAGS at the foot just above Newer/Older (John, 2026-09-21: "move
  // tags to the bottom of blog posts just above older/newer" — they are where-to-next, not
  // masthead). At desktop the grid in blog-post.scss places the same nodes into the two
  // columns; nothing renders twice and nothing is hidden behind a control.
  //
  // BACKLOG-0403 — the fold is the FEATURE template's, not every post's. It used to apply to all
  // of them, so a general post (an event, a science note) opened in a grid column beside an
  // empty cover slot with its headline centred in the narrow column. John, 2026-10-08:
  // "botanicals dont have listen ui but should use the same layout"; podcast and botanicals are
  // "the exception to general event or science rule". `tlr-post--feature` is the one switch
  // the stylesheet keys the fold on; a static literal, so nothing authored reaches the class.
  //
  // `tlr-layout-wide` goes WITH the fold: it exists to open the page column for the left/right
  // composition, so a general post (no fold) keeps core's column — the reading measure core
  // gives any text-only page — rather than an opened column with nothing laid out across it.
  //
  // BACKLOG-0505 — the IMAGE-LED composition. DOM order is again the phone order, which the
  // ticket makes image first: the cover, then the page head (core draws it into the slot, so the
  // title sits on the same grid as the cover without flattening core's wrappers), the byline,
  // the body, the tags, the nav. blog-post.scss places them beside the cover at desktop. Not
  // `tlr-post--feature`: the text-led fold's rules are that class's, and never meet this one.
  if (input.feature && input.imageLed) {
    return (
      `<article class="tlr-post tlr-post--image-led tlr-layout-wide">` +
      featuredImg + POST_HEAD_SLOT + meta + body + tagRow + nav + `</article>`
    );
  }
  const open = input.feature
    ? `<article class="tlr-post tlr-post--feature tlr-layout-wide">`
    : `<article class="tlr-post">`;
  return open + meta + featuredImg + body + tagRow + nav + `</article>`;
}
