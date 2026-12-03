// Module mount contract (ADR-0029, MOD-01). A vendored module frontend exports a
// `ModuleEntry` whose `Component` is the surface a `page_mode === 'module'` page
// renders in place of the normal content/blocks body.
//
// The registry maps module_key → ModuleEntry via a STATIC import (see index.ts) —
// not React.lazy. A vendored module is always in the bundle when installed, so
// lazy loading buys nothing and, worse, a lazy Suspense boundary does not hydrate
// cleanly under React Router's SSR (the client starts from the fallback while the
// server already rendered the component → the inner effects never run). Static
// import + direct render hydrates normally.
import type { FeedItemView } from "../lib/feed-template";
import type { ComponentType } from "react";
import type { ModuleFeedAlternate, ModuleFeedAlternateView } from "./feed-alternate-types";
import type { ModuleListenRowSeam } from "./listen-row-types";
import type { ModuleSignupListSeam } from "./signup-list-types";
import type { ModulePageView } from "./page-view-types";

export type { ModulePageView } from "./page-view-types";
export type { ModuleFeedAlternate, ModuleFeedAlternateView };

/**
 * A published child page of the module's mount pillar, server-projected from the
 * PageRead.children the page loader already fetched (BLOG-04). Carried into the
 * module Component as props so the module can render its index in the SERVER HTML
 * — the AEO floor an answer engine reads with JS disabled (Madi's "Finding-B":
 * a client-only mount is invisible). Deliberately slim — title + url parts + dates,
 * NEVER a body (token budget, PQ-1) and NEVER the author email (Orly B-5).
 */
export interface ModuleChildPage {
  slug: string;
  title: string;
  /** ISO-8601 publish time (BLOG-06) — the card's DISPLAYED + sort date. Optional: only a
   * windowed module (blog) carries it; the full-projection path (Providers/Ecom, sourced from
   * the slim PageListItem) omits it, and those cards fall back to createdAt. */
  publishedAt?: string | null;
  /** ISO-8601 create time — the fallback date when publishedAt is absent. */
  createdAt: string;
  /** ISO-8601 last-edit time — <lastmod>/dateModified. */
  updatedAt: string;
  /**
   * The ALBUM-02 EFFECTIVE card cover for THIS item's index card: the media-library UUID
   * core's resolver picked walking thumbnail → hero → first gallery image → first image
   * block → null. GENERIC to any module's index, not blog-specific: it is the same
   * `card_media_id` the pillar album grid renders (ALBUM-03), carried on `PageListItem` for
   * EVERY pillar child — so a module that reads `childPages` (a storefront index, a future
   * events index) gets a cover for free, and core names no module to supply it. Null is a
   * first-class value: the item resolved no cover and the module renders a coverless card,
   * never a broken image. Optional at the type level so a projection that predates this
   * (or a module that does not carry a cover) stays assignable.
   */
  cardMediaId?: string | null;
  /** Cover focal point X (0..1), or null to auto-centre the 4:5 crop. Only a thumbnail/hero
   *  cover carries a focal point; a gallery/block-derived cover auto-centres (null). */
  cardFocalX?: number | null;
  /** Cover focal point Y (0..1), or null to auto-centre the 4:5 crop. */
  cardFocalY?: number | null;
}

/**
 * Props the mount passes to a module's Component (ADR-0029 + BLOG-04 SSR seam).
 * All optional at the type level so a module that renders client-side and takes no
 * props (Providers' ProviderSearch) stays assignable to ModuleEntry.Component.
 */
/** One term of a windowed mount's own navigation vocabulary (BACKLOG-0199). */
export interface ModuleNavTag {
  slug: string;
  name: string;
  count: number;
  /** BACKLOG-0207 — the term's own sentence (the tag's `description`), when it has one. */
  description?: string | null;
}

/**
 * BACKLOG-0207 — what a windowed mount's `indexView` hook is told about ONE request: the
 * filter it carries, the page the window served, and the set's own vocabulary. Everything
 * here is already in hand in the loader; the hook costs no read.
 */
export interface ModuleIndexViewInput {
  /** The mount page's slug (e.g. 'blog'). */
  pageSlug: string;
  /** The mount page's own title (e.g. 'Blog') — what the view is a view OF. */
  pageTitle: string;
  /** The request's filter values (`?tag=`), trimmed, de-duplicated, first-seen order. */
  filterTags: string[];
  /** The page the module's window actually SERVED (it clamps out-of-range requests). */
  page: number;
  /** The window's vocabulary (`nav_tags`) — the terms the set's items carry. */
  navTags: ModuleNavTag[];
}

/**
 * BACKLOG-0207 — how core should present one filtered view of a mount. Every field optional;
 * an empty object means "the page as authored". Core applies it and names no module.
 */
export interface ModuleIndexView {
  /** The request names something that does not exist in this set → core answers an honest
   *  404 (never a soft 200, never a redirect home — AC-UPM03.04, BACKLOG-0202). */
  notFound?: boolean;
  /** The view's title — the `<title>` stem, `og:title`, and the page's h1. */
  title?: string;
  /** The view's meta description (and `og:description`). */
  description?: string;
  /** The view's canonical path + query, relative (e.g. `/blog?tag=podcast`) — what `og:url`
   *  says, so a module that `ownsCanonical` and core's OG block cannot disagree. */
  canonicalPath?: string;
}

export interface ModuleComponentProps {
  /** The mount page's slug (operator-chosen; e.g. 'blog'). Roots the child URLs. */
  pageSlug: string;
  /**
   * The mount pillar's PUBLISHED children, server-fetched → rendered in SSR HTML. For a
   * module that opted into SERVER-SIDE WINDOWING (`ModuleEntry.windowedIndex`, BLOG-09) this
   * is only the CURRENT page's slice — not the whole child set — paired with `childPagesTotal`
   * + `childPageSize` below. For a module that did not opt in (the default) it remains the
   * full published child set, exactly as before (Providers ignores it; Ecom's ShopIndex reads
   * the full set) — so the windowing change is additive and per-module.
   */
  childPages: ModuleChildPage[];
  /**
   * BLOG-09 — the TOTAL published child count (all pages), present ONLY for a windowed module
   * (`windowedIndex`). With `childPageSize` it lets the mount render an honest `Page X of Y` +
   * `rel=prev/next` without ever holding the whole set. `undefined` for a non-windowed module
   * (its `childPages` is already the full set, so the count is `childPages.length`).
   */
  childPagesTotal?: number;
  /** BLOG-09 — the bounded posts-per-page the server window applied (the backend owns this
   *  value and returns it). `undefined` for a non-windowed module. */
  childPageSize?: number;
  /** BACKLOG-0199 — the navigation vocabulary of the windowed set, as the module's own
   *  `/index` endpoint declared it (`nav_tags`): the taxonomy terms the items in THIS mount
   *  actually carry, most-used first, each with its count. Core relays it verbatim and reads
   *  nothing from it — a module that returns none gets `undefined`. It exists so a mount's
   *  filter nav can be the set's OWN vocabulary rather than the site's (the blog index used
   *  to render every tag on the site, including feed and product tags). */
  childNavTags?: ModuleNavTag[];
  /** Site identity (root loader) for absolute URLs + JSON-LD publisher. */
  siteName: string;
  /** Bare domain (PUBLIC_SITE_DOMAIN), '' when unset. Empty → same-origin relative URLs. */
  siteDomain: string;
  /**
   * Whatever the module's `indexData` hook returned during SSR (ecom09), or undefined when
   * the module declares none or the read failed. Typed `unknown` here because core does not
   * know the shape — the module that produced it is the module that consumes it, and it
   * narrows on its own side. Serialised into the loader data, so it hydrates identically.
   */
  indexData?: unknown;
}

/**
 * A module's server-side read of its OWN backend, performed BY CORE (AC-E2.09 / PQ-23,
 * added 2026-07-20). `path` is a same-backend absolute path ("/api/modules/<name>/…");
 * core prefixes `apiUrl`, and — ONLY when this render is an authenticated draft PREVIEW
 * — adds `?preview=1` and forwards the session cookie. Read-only: GET/HEAD only.
 *
 * SECURITY / HONESTY (pedagogical — this is a draft-visibility boundary):
 * Draft visibility is CORE's decision, not the module's. Core already computes it once,
 * from the explicit `?preview=1` signal on the incoming request (D-03: never on
 * cookie-presence alone), and the backend re-checks auth on the forwarded cookie — so an
 * anonymous `?preview=1` still 404s. Routing the module's read through this function
 * makes the module inherit that exact posture: on a PUBLIC render its read is anonymous
 * and published-only, and there is no argument, flag, or header a module can pass to opt
 * itself into drafts. The module never sees the cookie — core attaches it inside.
 *
 * Without this, the seams were structurally unable to preview: the module's own `fetch`
 * was always anonymous, so a DRAFT product's extension read 404'd, `pageBody` returned
 * null, and the editor previewed core's assembled body — a preview that does not show
 * what publishes (PQ-23).
 */
export type ModuleApiFetch = (
  path: string,
  init?: RequestInit,
) => Promise<Response>;

/**
 * Site identity a module's server hooks need for absolute URLs + publisher/author
 * fallback. Mirrors the values the mount already passes a module Component
 * (ModuleComponentProps) so a module's post-page JSON-LD publisher MATCHES its index.
 */
export interface ModuleServerContext {
  /** Site/Organization name — the publisher, and the author fallback (never an email). */
  siteName: string;
  /** Bare domain (PUBLIC_SITE_DOMAIN), '' when unset. Empty → same-origin relative URLs. */
  siteDomain: string;
  /**
   * The site's IANA timezone (`site_settings.site_timezone`), or null when unconfigured.
   *
   * A stored `timestamptz` is an absolute instant; presenting it as a local time needs to
   * know WHOSE local time. Carried here because it comes free off the site-settings read
   * core already performs for `siteName`, and because it is a site-level fact any module
   * with a time surface needs — core names no module by providing it (ADR-0047).
   *
   * NULL IS FIRST-CLASS and must not be defaulted to UTC by a consumer: a surface that
   * needs the zone should render what it can and SAY the zone is unset, rather than show
   * a wrong local hour as though it were right (PQ-5).
   */
  siteTimezone: string | null;
  /**
   * The brand's mark (`site_settings.contact.icon_mark`) at the header's rendition, or null
   * when the site has none (BACKLOG-0195). A module that renders the brand's mark (the trust
   * strip's five marks) uses THIS — one asset, the same one the header shows — and never a
   * mark of its own.
   */
  siteIconMark: string | null;
  /** The backend base URL for the module's OWN server-side reads (ADR-0046). A data-carrying
   *  extension fetches `${apiUrl}/api/modules/<name>/…` here — the ONE server read that keeps
   *  price parity (no client hydration, ADR-0044 §6). Same value core uses for its own reads.
   *
   *  PREFER `apiFetch` for the module's OWN extension read: a bare `fetch(apiUrl + path)`
   *  is always anonymous, so it cannot see a draft and the editor preview silently loses
   *  the module's render (PQ-23). `apiUrl` remains for reads that are PUBLIC by intent
   *  (a published-only sibling list). */
  apiUrl: string;
  /** Core-performed, preview-aware read of the module's own backend (see ModuleApiFetch).
   *  The module's extension read goes through here so a draft previews as it publishes. */
  apiFetch: ModuleApiFetch;
  /**
   * ECOM-REV-01 §6 — on a page an installed module calls a review target (`reviewTarget`),
   * the schema.org `Review` nodes of the reviews the page DISPLAYS (its anchored feed, in the
   * shown window), built by core's one Review emitter and WITHOUT `@context` — for the owning
   * module to nest under its `Product.review[]`, so Google reads them as reviews OF the
   * product. Core emits no standalone `Review` nodes on such a page (no duplicates); the
   * module that declared the target is responsible for placing these. `[]` everywhere else.
   */
  pageReviews: readonly Record<string, unknown>[];
}

/**
 * A module's server-side structured-data contribution to CORE page render (ADR-0041).
 * A blog post is a CORE child page rendered by core, so core cannot know to emit a
 * `BlogPosting` for it — instead core calls EVERY installed module's `pageJsonLd` for a
 * page and merges what they return, mirroring the backend tag-syndication seam
 * (`tag_syndication_providers()`, ADR-0034). Each module CLAIMS the pages it owns (a
 * page whose parent pillar is its own) and returns typed schema.org nodes; a module that
 * does not own the page returns `[]`.
 *
 * Returns PLAIN OBJECTS, never strings: core owns serialization + `<`-escaping
 * (serializeJsonLd) so a module can neither drift the escape posture nor inject
 * unvalidated markup — the trust boundary stays in core. Returning objects also keeps a
 * module's node builder free of any core import, so it unit-tests standalone (the same
 * reason blog-index.ts declares its own shapes).
 */
// Widened to async (ADR-0046): a data-carrying module (Ecom) must FETCH its extension
// (price/availability) to build the node, which is async. Blog's synchronous `object[]`
// still satisfies this — core `await`s the result either way, so no Blog change.
export type ModulePageJsonLd = (
  page: ModulePageView,
  ctx: ModuleServerContext,
) => object[] | Promise<object[]>;

/**
 * An already-safe HTML string, marked so `ctx.html` inserts it VERBATIM instead of
 * escaping it (ADR-0046 §4). Produced ONLY by `ctx.raw(...)`, which core provides —
 * a module cannot mint one from a plain string by accident, so the escaped path stays
 * the default path. The single legitimate use is `ctx.renderedBlocks` (core-rendered,
 * already escaped by renderSection). A module may INSPECT the brand field (e.g. to skip
 * an empty slot) but must never MINT one — only `ctx.raw` produces a ModuleRawHtml.
 */
export interface ModuleRawHtml {
  readonly __tlrRaw: string;
}

/**
 * One displayed review, as plain data, for `ctx.renderReviews` (ECOM-E4 slot 7).
 * The module supplies VALUES ONLY — core owns the markup and the escaping (review
 * text and author names are untrusted import data).
 */
export interface ModuleReviewData {
  /** 1–5 star rating. */
  rating: number;
  /** The review body text. */
  body: string;
  /** Displayed author name. */
  authorName: string;
  /** ISO datetime the review was left (feeds Review.datePublished downstream). */
  reviewedAt: string;
}

/**
 * The render context shared by `pageBody` and `pageJsonLd` (ADR-0046 §1/§2). Extends
 * the site-identity context with the three things a body-rendering module needs.
 *
 * SECURITY (pedagogical — this is the module raw-HTML trust boundary, ADR-0046 §4):
 * `pageBody` returns a STRING that core injects with `dangerouslySetInnerHTML`. The
 * control that keeps that safe is `html` — a tagged template whose EVERY `${}`
 * interpolation is escaped by the SAME primitive `renderSection` uses (lib/html-escape).
 * A module builds its markup with `ctx.html\`…\``, so it cannot accidentally emit an
 * unescaped extension value: the escape is automatic, not remembered. `raw(s)` is the
 * ONE deliberate opt-out, for a string core already escaped. A `pageBody` string built
 * WITHOUT `ctx.html` is a review-blocking finding (DOD-3 security axis, Orly).
 */
/** A Section content node as a module may hold one (the generated `SectionBlock["content"]`
 *  element). Structural — core narrows and validates it inside `renderProse`. */
export type ModuleProseNode = NonNullable<
  import("../lib/api/types.gen").components["schemas"]["SectionBlock"]["content"]
>[number];

export interface ModulePageRenderContext extends ModuleServerContext {
  /**
   * The page's authorable block body (slot 5 of the ADR-0044 product template),
   * assembled and ESCAPED by core (assembleBlocksBody/renderSection — the XSS-critical
   * emitter core keeps ownership of). A module PLACES this string via `ctx.raw()`; it
   * never re-renders or re-parses blocks.
   */
  renderedBlocks: string;
  /**
   * The SAME body, split at the lead section — for a template that wants the lead
   * description somewhere other than the top of the flow. The product template puts it
   * BESIDE the gallery rather than under it.
   *
   * `leadBlockHtml` is the page's first section on its own; `bodyWithoutLeadHtml` is
   * everything else, in order. Place both or neither: placing only the lead silently drops
   * the rest of what the author wrote.
   *
   * CORE STILL RENDERS. These are two views of markup core already produced and escaped —
   * the module chooses a POSITION and never sees block data, exactly as `renderGallery`
   * hands it a gallery it cannot hand-build (ADR-0046 §4). A code-mode page has no blocks
   * and therefore no lead: `leadBlockHtml` is "" and `bodyWithoutLeadHtml` is the whole body,
   * so a module placing both still renders everything.
   */
  leadBlockHtml: string;
  bodyWithoutLeadHtml: string;
  /**
   * Render a list of core Section CONTENT nodes — paragraphs, lists, subheadings, CTAs —
   * through the SAME emitter a Section body uses, escaped by core, and hand it back marked
   * raw for placement (v0.9.83 item 2). For prose a MODULE stores in its own table (Ecom's
   * pitch beside the cover): the module owns the words' home, core owns the rendering, and
   * no module ever builds prose markup (ADR-0046 §4). Null for an empty or absent list —
   * honest-empty, so a module tests one thing and skips the slot. Replaces ECOM-PDP-01's
   * lead-opening split (`leadOpeningParts` / `leadRemainderHtml`), which derived the fold
   * copy from the page's lead Section and rendered one block in two places.
   */
  renderProse: (nodes: readonly ModuleProseNode[] | null | undefined) => ModuleRawHtml | null;
  /**
   * Auto-escaping HTML tagged template. Static template markup (the module's own slot
   * elements) is trusted the same way its JSX is; every interpolated value is escaped.
   * `null`/`undefined` interpolate as ""; an array interpolates as its joined members
   * (each escaped); a `ctx.raw()` value interpolates verbatim.
   */
  html: (strings: TemplateStringsArray, ...values: unknown[]) => string;
  /** Mark an ALREADY-ESCAPED, core-produced string as safe for `html` to insert verbatim. */
  raw: (s: string) => ModuleRawHtml;
  /**
   * Render a DISPLAYED review set through CORE's shipped review-card + slider emitters
   * (lib/feed-reviews.renderReviewCard + lib/slider.sliderShell — the same markup a
   * reviews FEED renders, so a product's reviews and a feed's reviews read identically
   * and the existing slider enhancer upgrades both). ECOM-E4's slot 7 rides this.
   *
   * SECURITY (same posture as `renderGallery`): the cards are rendered and ESCAPED BY
   * CORE from the plain data the module supplies — the module places the result and
   * never hand-builds review markup (review text/author names are untrusted import
   * data). Returns pre-marked raw markup, or `null` for an empty list (honest-empty:
   * the module skips the slot — no stars, no "no reviews yet" claim; guardrail #4's
   * complement).
   */
  renderReviews: (reviews: ModuleReviewData[]) => ModuleRawHtml | null;
  /**
   * Render ONE of the page's gallery bindings through CORE's shipped gallery emitter
   * (lib/gallery-render.renderGallery — ADR-0009/0016/0021), by name. Returns the markup
   * ALREADY MARKED SAFE, or `null` for an unknown/empty binding (honest-empty: the module
   * skips its slot rather than emitting chrome for content that isn't there).
   *
   * SECURITY (ADR-0046 §4, the same posture as `renderedBlocks`): the gallery is rendered
   * and escaped BY CORE and handed to the module as an opaque, pre-marked value. The
   * module places it — `${ctx.renderGallery(name)}` inside `ctx.html` — and can neither
   * re-render it nor reach the media ids, alts, captions or hrefs it was built from
   * (`ModulePageView` carries gallery NAMES only). Returning a `ModuleRawHtml` rather
   * than a string is deliberate: the module never calls `ctx.raw()` for it, so `raw()`
   * stays the single reviewable opt-out it is documented to be (AC-E2.13).
   *
   * ANY of the page's gallery bindings is a valid name — which is what this always did;
   * the "valid names are the unplaced ones" clause this docstring used to carry was a
   * convention no code enforced, and it drifted (ECOM-GAL-01). A module places the gallery
   * its own stored config names. That means a gallery the author ALSO placed as a block in
   * the body can now render twice — deliberately: with the inference gone, that is the
   * author's call to make, and the module's editor control discloses it rather than
   * quietly excluding it. `{ uncropped: true }`: the whole photo, never an `ar=` crop (B-1).
   */
  renderGallery: (name: string, opts?: { uncropped?: boolean }) => ModuleRawHtml | null;
}

/**
 * The server-side body-render seam (ADR-0046 §1) — the render twin of `pageJsonLd`.
 * Core calls EVERY installed module for a CHILD page; the FIRST non-null result
 * SUBSTITUTES for the normally-assembled body, `null` falls through to normal
 * rendering. First-non-null, not merge: a body is singular, so at most one module owns
 * a page's body — two modules claiming one page is a scaffold-config error core asserts
 * loudly rather than resolving silently (PQ-5).
 *
 * Async by design: the module fetches its own extension data server-side via
 * `ctx.apiUrl` — the ONE read at SSR that keeps price parity (ADR-0044 §6, no client
 * hydration). A claimed page whose extension read 404s (a child of the pillar with no
 * extension row yet, or a draft) returns `null` → normal render.
 */
export type ModulePageBody = (
  page: ModulePageView,
  ctx: ModulePageRenderContext,
) => Promise<string | null>;

/**
 * A SANITIZED projection of the page being edited, passed to a module `editorTab`'s
 * `claims` predicate (ADR-0046 §3). Deliberately slim and route-free: core's editor
 * types (LoadedPage/EditorForm) stay core's, and a module claims on the pillar
 * predicate alone — canonically `(page) => page.parentSlug === '<module pillar>'`.
 * `parentSlug` is nullable here (unlike ModulePageView): the editor opens top-level
 * pages too, and a top-level page is simply not a claimable child.
 */
export interface EditorPageView {
  /** The page's UUID — the key a module's extension read/write is keyed by. */
  id: string;
  /** The page's own slug (the editor route segment). */
  slug: string;
  title: string;
  /** The parent pillar's slug, or null for a top-level page. The claim signal. */
  parentSlug: string | null;
  /** 'navigation' | 'module' — a module-mode page mounts a module, it is not a child. */
  pageMode: string;
}

/**
 * What a `reviewTarget` predicate may read (ECOM-REV-01 / ECOM-REV-02). The four fields
 * BOTH page views carry — the renderer's `ModulePageView` and the editor's `EditorPageView`
 * — so the same predicate answers "does this page carry Add your review?" on the public
 * page AND "does this page get a Reviews tab?" in the editor. A predicate that needed
 * `status` or a date would be asking the wrong question: a draft sellable is still the thing
 * its reviews are of. Narrowed on purpose; widen only with a reason on both sides.
 */
export type ReviewTargetView = Pick<EditorPageView, "id" | "slug" | "title" | "parentSlug">;

/**
 * A module-contributed editor tab (ADR-0046 §3). Core builds its own tab array, then
 * appends every installed module's `editorTab` whose `claims(page)` is true, and one
 * generic route (`workbench.$slug.x.$tab.tsx`) mounts the claimed tab's Component with
 * the existing EditorOutletContext. A module extends the editor for the pages it owns
 * with ZERO module-specific code in core (ADR-0029 isolation).
 */
export interface ModuleEditorTab {
  /** Route segment + tab id (e.g. "commerce"). Must be unique across installed modules. */
  id: string;
  /** Tab label. */
  label: string;
  /** Does this module edit this page? Canonically the pillar predicate. */
  claims: (page: EditorPageView) => boolean;
  /** Mounted with the editor's outlet context (useOutletContext<EditorOutletContext>()). */
  Component: ComponentType;
}

/**
 * Props the editor passes a module's `Editor` console (ADR-0047). A page-owning module
 * (Ecom, Blog) manages its items as CHILD pages of the pillar being edited, so it needs
 * the pillar's slug (roots child URLs + is the parent on create-and-navigate) and id.
 * A SELF-TABLE module (Providers) manages its own rows and simply ignores these — a
 * zero-arg `Editor` component stays assignable, so no Providers change is needed.
 */
export interface ModuleEditorProps {
  /** The module pillar's slug (operator-chosen; e.g. 'shop'/'blog'). The parent slug a
   *  console `+Product`/`+Post` create writes, and the root of each item's `/pillar/slug`. */
  pillarSlug: string;
  /** The module pillar's page UUID. */
  pillarId: string;
}

/**
 * A page-owning module's ITEM-EDITOR calibration (ADR-0047 §4). When core opens the editor
 * for one of the module's items (a child of its pillar), it shapes the editor to the item
 * instead of the generic page: a calibrated tab set and the item's noun. The module DECLARES
 * this; core reads it generically (no module name in core, ADR-0047 §7 — the next page-owning
 * module gets an item-shaped editor by declaring this, with zero core change).
 */
export interface ModuleItemEditor {
  /** The item's SINGULAR noun ("Product" / "Post"): relabels the former "Page" tab and its
   *  "Page …" fields (Page Title → Product Title). `adminLabel` is the plural list name. */
  noun: string;
  /** The CORE editor tab ids this module's item shows, in order (a subset of "page" |
   *  "content" | "images" | "feeds" | "video"). "page" leads when listed first, relabelled to
   *  `noun`; an omitted core tab is dropped (Feeds for a product). The module's own
   *  `editorTab` (e.g. Commerce) is appended by core and need not be listed here. */
  coreTabs: string[];
  /** BACKLOG-0454 — items carry a Published date an editor may set (a post; not a product). */
  dated?: boolean;
}

/**
 * A slim, live projection of the ITEM being edited, passed to a module's `ItemAside` (BLOG-11).
 * Core maps its master editor form onto this shape on every keystroke; the module reads it (it
 * NEVER writes back — the aside is advisory, AC-11.03). Deliberately route-free and api-free:
 * core's editor types stay core's, and `blocks` is projected as `{ type }`-bearing nodes the
 * module narrows by discriminator (the ADR-0046 isolation posture — no extension type crosses).
 */
export interface ModuleItemBlock {
  type: string;
}
export interface ModuleItemContent {
  /** The item title (post/product). */
  title: string;
  /** The meta description; "" when unset. */
  metaDescription: string;
  /** The author's declared focus phrase; "" when unset. */
  searchPhrase: string;
  /** The item's URL slug. */
  slug: string;
  /** Assigned tag slugs. */
  tagSlugs: readonly string[];
  /** Whether a hero image is chosen. */
  hasHeroImage: boolean;
  /** "blocks" (Panels) | "code" (Custom HTML). */
  contentMode: string;
  /** The typed block stack (authoritative in blocks mode). */
  blocks: readonly ModuleItemBlock[];
}

/** Props core passes a module's `ItemAside`. `content` is the live draft; `itemSlug` roots the
 *  in-editor links a check points the author to (AC-11.06). */
export interface ModuleItemAsideProps {
  content: ModuleItemContent;
  itemSlug: string;
}

/**
 * A module's client-enhancement gate (ECOM-E6, ADR-0029): inspect the DOM for the module's
 * own markers, lazily import the enhancer on a hit, return a cleanup (directly or via
 * promise). Two homes, by what the enhancer needs (ADR-0093 / PERF-04):
 *
 *   • PLAIN DOM → `modules/<name>/frontend-react/public-enhance.ts` exports `<name>PageEnhance`,
 *     and the scaffold registers it in `app/modules/public-enhance.ts` — the React-free list
 *     the public bootstrap runs on EVERY public document. Not a registry field: the registry
 *     is React, and the bootstrap must never import it.
 *   • MOUNTS REACT → `ModuleEntry.islandEnhance`, with `hydrationMarker` (below).
 */
export type ModulePageEnhance = (
  root: Document,
) => Promise<(() => void) | undefined | void> | (() => void) | undefined | void;

export interface ModuleEntry extends ModuleListenRowSeam, ModuleSignupListSeam {
  /**
   * THE MODULE'S OWN FEED CARD (John, 2026-09-14: a product card is an ecom primitive, reused
   * everywhere a list of products is reflected). When a `media` block places one of this
   * module's feeds, core hands each record here and renders the string it gets back; a module
   * without one gets core's generic card. React-free by contract — this runs inside core's SSR
   * feed pipeline on brochure documents that ship no React (PERF-04). `imageTag(cls)` is core's
   * image pipeline for the record (media id → srcset), offered so the module need not own it.
   */
  feedCard?: (item: FeedItemView, imageTag: (cls: string) => string) => string;
  /**
   * THIS MODULE'S RECORDS ARE ARTICLES (BACKLOG-0266). Core's open-record card treats a record
   * as a thing to choose (a person, a product): the name is not a link, and the one action is
   * a CTA whose words the module supplies. An article is read, not chosen, so its title is the
   * action: with this flag the title carries the link and there is no separate CTA, on the
   * standing card and the panel row alike. It is the RSS card's posture for a module feed.
   */
  feedTitleIsLink?: boolean;
  /**
   * The public mount surface. Receives ModuleComponentProps from the mount. A
   * client-only module (Providers) may ignore them; a module that must be
   * server-rendered for AEO (Blog) reads childPages to render its index in the
   * SSR HTML (BLOG-04 / AC-BLOG04.02).
   */
  Component: ComponentType<ModuleComponentProps>;
  /**
   * Optional CONTENT-COLUMN WIDTH, in px, for the page this module is mounted on.
   *
   * Core renders every page inside `.tlr-page-column`, capped at `$tlr-content-max`
   * (1100px since 2026-09-10; 1280px before) — a column sized for authored content. A module whose surface is a GRID rather
   * than prose may legitimately need a different measure: Providers' three-across card row
   * wants 1680px, derived from its own card geometry (3 × 539px card + 2 × 32px gap), not
   * chosen for effect.
   *
   * WHY A SEAM AND NOT A CLASS. A module's own stylesheet cannot win this: CSS Modules
   * hashes its selectors, and its load order relative to `app.scss` is not guaranteed —
   * which is exactly why the older `.tlr-layout-wide` escape had to repeat its class three
   * times to out-specify the column's `:has()` binding rule. Core applies the value as an
   * inline custom property instead, and an inline property beats every selector without
   * anyone counting specificity.
   *
   * Absent (the default) means "I am prose-shaped, use the reading column" — which is the
   * right answer for most modules, and the reason this is optional rather than required.
   * Core stays module-agnostic: it reads a number off the entry and never learns a module's
   * name (ADR-0029).
   */
  pageWidth?: number;
  /**
   * Opt into SERVER-SIDE WINDOWING of the mount's children (BLOG-09). When `true`, the page
   * loader does NOT project the whole `PageRead.children` set into `childPages`; instead it
   * fetches one bounded, published-only page from the module's own `GET /api/modules/<key>/index`
   * endpoint (using the request's `?page`), and passes that slice plus `childPagesTotal` /
   * `childPageSize`. Absent/false (the default) preserves the full-child projection — so a
   * module that renders its whole index from props (Ecom's ShopIndex) is untouched, and a
   * module that must scale (Blog) opts in by exposing the endpoint AND setting this. Keyed on a
   * generic flag, never a module name — core stays module-agnostic (ADR-0029).
   */
  windowedIndex?: boolean;
  /**
   * BACKLOG-0199 — this module's mount EMITS ITS OWN `<link rel="canonical">`, so core must
   * not also emit one for the mount page.
   *
   * Core's canonical is path-only, on the stated reasoning that "nothing on a public route is
   * worth canonicalizing differently by `?`". That is true of every page core owns and false
   * of a mount whose query IS the content: the blog index's `?tag=` is a distinct, indexable
   * collection and its `?page=` a distinct position in one. Both were emitted, and once the
   * module's canonical stopped agreeing with core's, the page carried two contradicting
   * canonicals — which a crawler resolves by ignoring both.
   *
   * A flag, not a module name (ADR-0029): core asks the registry whether the mount owns its
   * head and steps back. A module that sets this and emits nothing gets NO canonical, which is
   * why it is opt-in rather than inferred.
   */
  ownsCanonical?: boolean;
  /**
   * BACKLOG-0203 — this module's pillar keeps its OWN tag collection: the URL of the listing of
   * the pillar's children carrying `tagSlug`, which is the CANONICAL listing for them (the blog's
   * filtered index `/blog?tag={slug}`, Madi's ruling in BACKLOG-0199 AC-5).
   *
   * Core's `/tag/{slug}` hub asks for it when every page on the hub is a child of ONE pillar
   * mounting this module, and 301s there instead of serving the same pages at a second,
   * uncanonicalized address (`lib/tag-collection.ts` holds the rule). A hub with any other page
   * on it stays where it is.
   *
   * A function rather than a flag so the module spells its own query string — the index that
   * parses `?tag=` is the only thing that should build one. Absent = the module collects no tags
   * (Ecom, Providers): its children's tags stay on core's hub. Core names no module (ADR-0047).
   */
  tagCollectionHref?: (pillarSlug: string, tagSlug: string) => string;
  /**
   * BACKLOG-0207 — a WINDOWED mount's filtered views are its own pages: `/blog?tag=podcast` is
   * the podcast collection, not "Blog" a sixth time. Core calls this in the loader, once per
   * render of a windowed mount whose window was read, and applies what it returns — a 404 for
   * a filter that names nothing in the set, and the view's title, description and canonical
   * path for the head and the h1. Pure and synchronous: it is told everything it needs
   * (`ModuleIndexViewInput`), so it can never add a read to the page. Absent = every view of
   * the mount presents as the page itself, as before. Core names no module (ADR-0047).
   */
  indexView?: (input: ModuleIndexViewInput) => ModuleIndexView;
  /**
   * Optional server-side INDEX-DATA hook (ecom09). Called once per render of the module's
   * MOUNT page, with a server context and the published child projection, and whatever it
   * returns is handed to `Component` as `indexData` — in the SERVER HTML, so a storefront's
   * prices are in the page an answer engine reads with JavaScript off, and never a client
   * fetch that flashes in after hydration (price parity, ADR-0044 §6). One read for the
   * whole index; the module owns the shape. A rejected promise renders the index without it
   * rather than failing the page. Core names no module (ADR-0047).
   */
  indexData?: (
    ctx: ModuleServerContext,
    childPages: ModuleChildPage[],
  ) => Promise<unknown>;
  /**
   * Optional server-side structured-data hook (BLOG-02b / ADR-0041). Core calls it
   * during render for a core page and injects the returned nodes as ld+json. Absent on
   * a module that contributes no page-level structured data (Providers).
   */
  pageJsonLd?: ModulePageJsonLd;
  /**
   * Optional whole-index feed-discovery seam (DOD-3 Finding A). When this module is
   * mounted on a page (`page_mode === 'module'`), core's `meta()` calls this with a slim
   * view of the mount page and, when it returns a descriptor, emits one
   * `<link rel="alternate" type="application/rss+xml">` in the document head — the
   * module's TOP-LEVEL feed (e.g. blog's `/rss/blog` "all posts"). The module owns the
   * href + title, so CORE NAMES NO MODULE: it dispatches purely by the page's
   * `module_key` (mirroring how `pageJsonLd` resolves the owning module), and the blog
   * ↔ `/rss/blog` coupling lives in the blog module, not in core. Returns `null` when the
   * module has no whole-index feed for THIS page (honest — core then advertises nothing;
   * it never points at a feed that does not exist). Absent on a module with no whole-index
   * feed at all (Providers, Ecom). The per-tag `rssAlternates` seam is separate + already
   * data-driven — this covers only the module's single aggregate feed.
   */
  feedAlternate?: (view: ModuleFeedAlternateView) => ModuleFeedAlternate | null;
  /**
   * Optional server-side BODY-render hook (ADR-0046 §1). Core calls it for a CHILD page
   * during render; the first non-null result substitutes for the assembled body. Absent
   * on a module that does not own any core page's body (Blog, Providers).
   */
  pageBody?: ModulePageBody;
  /**
   * ECOM-REV-01 — is this child page something a visitor can REVIEW? A pure predicate on the
   * sanitized view (no I/O — core asks it before the block stack is assembled, ahead of the
   * `pageBody` claim). When an installed module answers true, the page's first inline reviews
   * feed carries the "Add your review" link and the side-panel form beside it. Absent = never:
   * a review must be OF something Google reads reviews for (a Product), so Blog declares
   * nothing here and a post page renders its reviews feed without the link.
   */
  reviewTarget?: (view: ReviewTargetView) => boolean;
  /**
   * Optional editor tab this module contributes for the pages it owns (ADR-0046 §3).
   * Core appends it to the tab bar when `claims(page)` is true. Absent on a module that
   * adds no editor surface to a core page.
   */
  editorTab?: ModuleEditorTab;
  /**
   * MORE editor tabs, same shape and same dispatch as `editorTab` (`/workbench/:slug/x/:id`),
   * for a module whose configuration wants several tabs on ONE page — the shop pillar's
   * Coupons · Shipping & Tax · Orders (John, 2026-09-09: "move all the site/commerce tab
   * stuff into the Shop module … tabs in workbench/shop/module"). `claimedEditorTabs`
   * merges `editorTab` and `editorTabs`; a tab claims the page it belongs on, so the same
   * declaration can serve the pillar and its items. Core names no module (ADR-0047).
   */
  editorTabs?: ModuleEditorTab[];
  /**
   * Which of a page's gallery bindings THIS module renders in the page's body
   * (ECOM-GAL-01). The editor's "On this page" filters — the Images pane's and the
   * Galleries band's — count these as placed, alongside the bindings core can see for
   * itself in the block stack and the `{{gallery.NAME}}` tokens.
   *
   * WHY CORE CANNOT WORK THIS OUT. Core knows what IT placed. A module that owns a page's
   * body places galleries core never sees, from config core cannot read (ADR-0046
   * isolation — core does not know the word "commerce", let alone `sellable_ext`). Without
   * this seam, an author who chose a product's gallery in Commerce would then fail to find
   * it under "On this page" — the same class of lie the story that added this removed from
   * the render path, reappearing one tab away.
   *
   * Called with a slim editor view of the page and a preview-aware `apiFetch` (the same
   * core-performed read `pageBody` gets, so a DRAFT product's config is visible to the
   * editor). Every installed module that declares it is called and the results are merged;
   * a module that does not own this page returns `[]` — the `pageJsonLd` posture, so core
   * dispatches without naming anyone.
   *
   * Read on load only. A module whose tab CHANGES the choice while the editor is open
   * reports it live through `EditorOutletContext.reportPlacedGalleries` instead — the
   * editor deliberately does not revalidate its loader mid-edit (it would reset the
   * client-owned form), so the seam seeds and the report freshens.
   */
  placedGalleryNames?: (
    page: EditorPageView,
    ctx: { apiFetch: ModuleApiFetch },
  ) => Promise<string[]>;
  /**
   * The author management surface (the module's CONSOLE), mounted in the editor for a
   * module page (ADR-0029 / MOD-01 author CRUD; the item LIST for a page-owning module,
   * ADR-0047). Fetches + mutates its own data via the module's API / core page API. It
   * receives the pillar (ModuleEditorProps) so a page-owning module can list + create its
   * child-page items; a self-table module ignores the props. Absent → no module tab.
   */
  Editor?: ComponentType<ModuleEditorProps>;
  /** Tab label for the editor's module surface (e.g. "Providers"). Defaults to "Module". */
  adminLabel?: string;
  /**
   * ITEM-EDITOR calibration (ADR-0047 §4) for a page-owning module: how core shapes the
   * editor when editing one of this module's items (a child of its pillar) — the tab set +
   * the item noun. Absent on a self-table module (Providers, whose items aren't core pages)
   * and on a module that wants its items edited as generic pages.
   */
  itemEditor?: ModuleItemEditor;
  /**
   * Optional persistent ADVISORY aside this module renders ALONGSIDE the item editor (BLOG-11).
   * Core mounts it beside the tab outlet for one of the module's ITEMS (a child of its pillar),
   * passing the live `ModuleItemContent` so it scores the working draft as the author writes.
   * Declared ONLY by a module that has an item-level advisory surface (Blog's optimization
   * score) — so it is structurally scoped: a product editor gets no panel unless Ecom also
   * declares one (AC-11.05). It is a READ over the draft — it must not mutate content or gate
   * publish (AC-11.03). Core never names a module here — the same seam serves the next one.
   */
  ItemAside?: ComponentType<ModuleItemAsideProps>;
  /**
   * Optional FOLD editor this module renders INSIDE its item's settings tab (the noun tab —
   * "Sellable"), beside the cover image (v0.9.83 item 2, John 2026-09-20: "keep cover + pitch
   * in the sellable tab"). The cover is core's (the page thumbnail); what the module owns is
   * the copy that sits beside that picture on the public page — Ecom's pitch. Core mounts the
   * component in the right-hand column next to the cover control and passes nothing: it reads
   * the item from the outlet context (`useOutletContext<EditorOutletContext>()`) exactly as a
   * module `editorTab` does, and persists through its own module endpoint. Declared only by a
   * module whose item HAS a fold; a post gets no band unless Blog declares one.
   *
   * THE BAND IS A GRID the component fills by CLASS: a child carrying `tlr-item-fold-beside`
   * sits beside the cover (the copy — Ecom's pitch); one carrying `tlr-item-fold-below` takes
   * the full-width row under cover and copy (Ecom's product gallery + thumbnails). Core lays
   * the areas out; the module decides what goes in them.
   */
  ItemFold?: ComponentType;
  /**
   * PUBLIC MARKUP THIS MODULE CAN ONLY ENHANCE WITH REACT (ADR-0093 / PERF-04). A substring of
   * the page's rendered `html`; when present, `lib/hydration.ts` hydrates the document — the
   * same rule ALT-03's `data-tlr-primitive` follows — and `islandEnhance` runs from the
   * hydrated trigger in `page-view.tsx`. A module whose client half is plain DOM declares
   * NEITHER of these: it ships a React-free `public-enhance.ts` (see `ModulePageEnhance`) and
   * the scaffold registers that in `app/modules/public-enhance.ts`, which the public bootstrap
   * runs on every public document. Core names no module; the marker is the module's own.
   */
  hydrationMarker?: string;
  /**
   * The React-mounting twin of a `public-enhance.ts` gate: runs only on a HYDRATED document
   * whose html carries `hydrationMarker` (the Providers feed-card side panel is the motivating
   * case — it mounts a real `<dialog>` component, as `primitive-mount-enhance` did before 1.0.1).
   * Same shape as `ModulePageEnhance`: inspect the DOM, import on a hit, return a cleanup.
   */
  islandEnhance?: ModulePageEnhance;
  /**
   * Capabilities this module provides, as opaque strings (ECOM-FRESH-M1b).
   *
   * The one thing core needs to know about an optional module is "is the thing that powers this
   * feature installed?" — and it must learn that WITHOUT naming a module (ADR-0047). So a module
   * declares what it provides and core asks the registry.
   *
   * This is deliberately the SMALL version of the answer. The Signup block is CORE's — it is a
   * heading, a field and a POST, with no ESP knowledge — so core does not need a module to
   * contribute a block TYPE (a panel + editor + renderer dispatch registry). It only needs to know
   * whether to OFFER the block, because a signup with nothing behind it is a form that goes
   * nowhere. One module wanting one block does not meet the Rule of Three for the full seam
   * (Cesar, 2026-07-29); when a second module wants a block, that is when it earns its place.
   *
   * Known capability: `email-signup` — something can accept a consented address and mirror it.
   */
  capabilities?: string[];
  /**
   * Optional SITE-LEVEL configuration surface, rendered on the workbench's Site tab
   * (ECOM-FRESH-M1b). This is the seam for an INTEGRATION-SHAPED module — one with no pillar
   * page at all.
   *
   * Every other module surface above hangs off a PAGE: `Editor` needs a module pillar,
   * `editorTab` a page it owns, `ItemAside` an item. That covers content modules (Blog,
   * Providers both declare `mount.page_key`), but `email` declares none — it is not content,
   * it is a site-wide integration whose settings belong with the site's other settings. Before
   * this seam there was nowhere for it to live, and the Site tab had no module awareness at all.
   *
   * Core stays module-agnostic (ADR-0047): the Site tab ITERATES the registry and renders every
   * entry that declares a `SiteConfig`, in registry order. It never names a module, so the next
   * integration module (analytics, a payment processor's keys, forms) gets the same surface for
   * free. A module with a pillar page must NOT use this — its config belongs on its own page.
   */
  SiteConfig?: ComponentType<Record<string, never>>;
  /** Section heading for the Site-tab config surface (e.g. "Email"). Defaults to the registry key. */
  siteConfigLabel?: string;
  /**
   * Which column of the Site tab this panel sits in. Defaults to `"left"`, which is where
   * every panel used to land. (The top-level Commerce tab that took `"right"` was retired on
   * 2026-09-09 — a module with a pillar page puts its configuration on that page's own tabs,
   * `editorTabs`; the shop's Coupons · Shipping & Tax · Orders are the worked example.)
   *
   * John placed Email above Social on the left and Payments on the right (2026-08-04). Core
   * cannot make that arrangement itself without naming modules, which ADR-0047 forbids — so the
   * MODULE declares where its panel belongs and core still names none. A third integration module
   * picks its side the same way, or says nothing and lands on the left.
   */
  siteConfigColumn?: "left" | "right";
  /**
   * Optional SUB-VIEWS reached FROM a `SiteConfig` panel, one route deeper
   * (ECOM-FRESH-M6b). Keyed by url segment; core mounts them generically at
   * `/workbench/commerce/:moduleKey/:view (kept as an alias route since 2026-09-09 — the surfaces themselves live on the pillar's `editorTabs`)` and names no module, exactly as `x/:tab` does for
   * page-editor tabs.
   *
   * WHY THE SEAM EXISTS AT ALL, rather than a route per module. Some site-level surfaces are
   * genuinely bigger than a settings panel — a compliance evidence report, an integration's
   * delivery log — and putting a data grid into the config column would fight the Stack's gap
   * rhythm and force a horizontal scroll at that width (PQ-15). But hardcoding
   * `commerce/payment-scripts` in core's route table would make core name a module, which is
   * the one thing ADR-0047 exists to prevent. A generic segment gives the depth without the
   * coupling.
   *
   * WHAT BELONGS HERE: something read a few times a year that a panel should LINK to, never
   * something an operator uses daily. A permanent nav item for a rarely-read document is ink
   * that does not earn its place (PQ-2); a sub-route is how it stays reachable without
   * becoming furniture.
   */
  siteConfigViews?: Record<string, ComponentType<Record<string, never>>>;
  /**
   * Human-facing module identity, surfaced read-only on the Page tab of a module
   * page (the page can't be edited — it mounts this module, ADR-0029). PROVIDED BY
   * THE MODULE (mirrors module.json's title/description) so core never hardcodes a
   * module's copy — the same generalises to blog/ecommerce.
   */
  title?: string;
  summary?: string;
}

/** module_key → entry. The scaffold injects one import + one row per installed module. */
export type ModuleRegistry = Record<string, ModuleEntry>;
