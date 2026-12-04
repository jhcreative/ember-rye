// Server-only page render pipeline — shared by the home and [slug] routes.
// Mirrors the SvelteKit +page.server.ts behavior (CMS-03, ADR-0005):
//   fetch the page → SCSS → dart-sass (resolves nesting) → scopeCss (PostCSS,
//   prefixes [data-page="slug"]) → IIFE-wrap the JS. Pipeline order matters:
//   sass first so PostCSS only ever sees flat CSS (see cms-03 contract §3).
//
// The PageRead type comes from the generated OpenAPI types (behavior-contract
// C-2) — NOT a hand-written shape. If the backend schema changes, this breaks
// at typecheck, exactly as intended.
import { redirect } from "react-router";
import { carriesPageHeadSlot } from "./page-head-slot";
import { CHROME_FETCH_TIMEOUT_MS, PAGE_FETCH_TIMEOUT_MS } from "./fetch-bounds";
import { backendHeaders } from "./api.server";
import type {
  ModuleChildPage,
  ModuleIndexView,
  ModuleNavTag,
  ModuleServerContext,
} from "../modules/types";
import { moduleRegistry } from "../modules/index";
import { heroTextViewOf, type HeroTextView } from "./hero-text";
import type { HeroPhotoPreview } from "./hero-photo";
import { composePillarHtml } from "./pillar-slot";
import { pillarItemList } from "./pillar-jsonld";
import { ogTypeFromJsonLd, type OgType } from "./social-meta";
import {
  assembleHeroCode,
  jsonLdOrigin,
  ownEntityJsonLd,
  pageNodeJsonLd,
  type PageRead,
  type RedirectResolve,
} from "./render-page-common.server";
import {
  moduleApiFetchFor,
  moduleBodyFor,
  moduleJsonLdFor,
  moduleRenderCtxFactoryFor,
  resolveSiteIdentity,
} from "./render-page-module.server";
import {
  fetchModuleIndexWindow,
  fetchSiteBindings,
  pageParamOf,
  tagParamsOf,
  toChildLinks,
} from "./render-page-data.server";
import { assembleCodeBody } from "./render-page-code-body.server";
import { assembleBlocksBody } from "./render-page-blocks-body.server";

export interface RenderedPage {
  slug: string;
  title: string;
  /**
   * The page's meta description (EDITOR-3P) — emitted as `<meta name="description">`
   * by the public route. Null when the operator hasn't set one; the route then falls
   * back to the title. Madi's AEO surface.
   */
  metaDescription: string | null;
  /**
   * BACKLOG-0226 — the page's share title: og:title + twitter:title when set, else the title.
   * `<title>` and the nav label never read it. Null when none is set.
   */
  ogTitle: string | null;
  /**
   * The page's on-page subtitle — the deck rendered as an `<h2>` directly under the `<h1>`.
   * Null when none is set, and the page then renders exactly as it did before the field
   * existed. Distinct from `metaDescription`, which is written for a search result.
   */
  subtitle: string | null;
  /**
   * Final body html. For a leaf/child/plain page this is the authored html
   * verbatim. For a pillar it is the authored html with the system child list
   * spliced into the `<nav data-pillar-children>` slot (or appended) — see
   * composePillarHtml (AC-UPM03.02). Composed server-side so the wrapper renders
   * as a single trusted html block (no element split across innerHTML blocks).
   */
  html: string;
  css: string;
  iife: string;
  /**
   * Slug of this page's top-level parent, or null for a top-level page. Drives
   * the child route's breadcrumb (AC-UPM03.03).
   */
  parentSlug: string | null;
  /**
   * True iff this top-level page has children — i.e. it rendered as a pillar
   * (its `html` already carries the composed child list). Leaf/child pages are
   * false. The route uses this only for meta/telemetry, not for re-injection.
   */
  isPillar: boolean;
  /**
   * The page's own tags (UPM-02), slimmed to {slug,name}. The chrome surfaces
   * these as small links back to each tag's hub (PageTags component); empty when
   * the page is untagged.
   */
  tags: { slug: string; name: string }[];
  /**
   * schema.org JSON-LD documents (one per feed with items), emitted server-side
   * for answer-engine citability (Plan 1, AEO). Rendered as
   * `<script type="application/ld+json">` blocks by PageView. Empty when the page
   * has no feeds or all feeds were empty/unreachable.
   */
  jsonLd: string[];
  /**
   * HERO-01 composition (mirrors pages.hero_layout): 'image_hero' renders the
   * full-bleed Image Hero (using heroMediaId), 'text_hero'/'simple_text' render the
   * standard page with the canonical title.
   */
  heroLayout: string;
  /** Media-library UUID of the hero image (image_hero only); null otherwise. */
  heroMediaId: string | null;
  /** Hero focal point (0..1 fractions, D-08) for the 4:5 mobile crop; null = auto-centre. */
  heroFocalX: number | null;
  heroFocalY: number | null;
  /** BACKLOG-0594 — the photo hero's preview (PageRead.hero_preview); null renders as before. */
  heroPreview: HeroPhotoPreview | null;
  /** BACKLOG-0206 — the page's EFFECTIVE cover (PageRead.card_*: thumbnail → hero → gallery →
   *  block), the og:image fallback after the hero. Null when the page resolved none. */
  coverMediaId: string | null;
  coverFocalX: number | null;
  coverFocalY: number | null;
  /** BACKLOG-0227 — the description of the picture the page shares (PageRead.share_image_alt:
   *  hero, else the effective cover; library alt → placement alt). Null → og:image:alt uses the
   *  title. */
  shareImageAlt: string | null;
  /** BACKLOG-0206 — og:type from the owning module's structured data (Product → product,
   *  BlogPosting → article), `website` for every page core renders on its own. */
  ogType: OgType;
  /**
   * HERO-02 — the Text Hero's authored copy, for heroLayout='text_hero'. Null when the
   * page authored none. Plain author TEXT only: `body` is split into paragraphs by the
   * RENDERER (blank lines), never by author markup, and every field lands as a React
   * child. The `code` slot is deliberately NOT here — see heroCode.
   */
  heroText: HeroTextView | null;
  /**
   * HERO-02 — the Text Hero's code slot, ALREADY ASSEMBLED (raw html, compiled+scoped
   * css, IIFE-wrapped js), exactly as the page's own buffers are. Null when the hero
   * carries no code.
   *
   * Kept separate from `heroText` on purpose: the client is handed the assembled output,
   * never the source buffers. Shipping the raw scss/js as well would double the payload
   * and put an unassembled copy of privileged content on a public page for nothing.
   */
  heroCode: { html: string; css: string; iife: string } | null;
  /**
   * ADR-0029 — when this page is in `module` mode, the installed module's key
   * (e.g. 'providers'); null for a normal `navigation` page. When set, the route
   * renders the module's mount surface instead of the html body (which is empty
   * here — a module page has no authored content buffers to assemble).
   */
  moduleKey: string | null;
  /**
   * ADR-0046 §1 — the key of the module that OWNED this page's body, or null when core
   * assembled it. Distinct from `moduleKey` above: that one marks the module's MOUNT
   * PILLAR (`/blog`), this one marks one of its ITEMS (a post under it).
   *
   * The chrome reads it to answer "is this page a module item?" without naming a module
   * (ADR-0029): an item's own title stays in its column and the band carries the SECTION
   * it belongs to, where an ordinary page docks its own title. Null on every page core
   * renders itself, so nothing but a module item changes.
   */
  bodyModuleKey: string | null;
  /** BACKLOG-0505 — the owning module's body carries the page-head slot (lib/page-head-slot):
   *  the chrome draws the head there, not at the top of the column. False on every page whose
   *  body has no slot, which is every page before 0505. */
  headInBody: boolean;
  /**
   * BLOG-04 SSR seam — the module pillar's PUBLISHED child pages, projected from
   * the PageRead.children this loader already fetched. Passed to the mounted
   * module Component so it can render its index (the blog post list) in the SERVER
   * HTML — the AEO floor with JS disabled (AC-BLOG04.02). Published-filtered here
   * so a draft post never reaches the public index (Orly's draft obligation);
   * empty for a non-module page or a module with no children.
   *
   * BLOG-09 — for a module that opted into server-side windowing (`ModuleEntry.windowedIndex`)
   * this is only the CURRENT page's slice (fetched from the module's `/index` endpoint using
   * the request's `?page`), paired with `moduleChildrenTotal`/`moduleChildrenPageSize` below.
   * For every other module it stays the full published child projection (unchanged).
   */
  moduleChildren: ModuleChildPage[];
  /** BLOG-09 — total published children across all pages, for a windowed module only; the
   *  mount derives `Page X of Y` + `rel=prev/next` from it. Undefined otherwise. */
  moduleChildrenTotal?: number;
  /** BLOG-09 — the bounded posts-per-page the server window applied (backend-owned). */
  moduleChildrenPageSize?: number;
  /** BACKLOG-0199 — the windowed set's own navigation vocabulary, relayed verbatim from the
   *  module's `/index` (`nav_tags`). Undefined for an unwindowed mount or an endpoint that
   *  declares none. */
  moduleChildrenNavTags?: ModuleNavTag[];
  /** BACKLOG-0207 — how the mount presents THIS filtered view (its title, description and
   *  canonical path), as the module's `indexView` hook decided. Undefined when the module has
   *  no hook or its window could not be read — the page then presents as authored. */
  moduleIndexView?: ModuleIndexView;
  /** ecom09 — what the module's `indexData` hook returned for this render, if it has one. */
  moduleIndexData?: unknown;
}

/**
 * REDIRECTS-01 — consult the core 301 map for the REQUEST's public path.
 *
 * Looks up the actual incoming pathname (not the route param): the backend
 * normalizes trailing slashes (AC-R1.04), so `/old-product/` and `/old-product`
 * both resolve. The stored, write-validated `new_path` is the redirect target —
 * never anything derived from the request — which is what keeps this closed to
 * open-redirect/header-injection games (AC-R1.05; the write path enforces
 * relative-site-path-only). The query string rides along verbatim (AC-R1.07).
 *
 * Fail-soft on lookup errors: a redirects-API hiccup must degrade to the honest
 * 404 the visitor would have gotten anyway, never a 500 on the miss path.
 */
export async function resolveRedirect(
  apiUrl: string,
  request: Request,
): Promise<string | null> {
  const url = new URL(request.url);
  try {
    const res = await fetch(
      `${apiUrl}/api/redirects/resolve?path=${encodeURIComponent(url.pathname)}`,
      { signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS) },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as RedirectResolve;
    return body.new_path + url.search;
  } catch {
    return null;
  }
}

async function fetchPage(
  apiUrl: string,
  path: string,
  slug: string,
  request: Request,
): Promise<RenderedPage> {
  // DRAFT PREVIEW (D-03 — content-leak fix). A draft renders publicly ONLY under an
  // explicit preview signal — the `?preview=1` the workbench "View ↗" appends — never
  // on cookie-presence alone. Forwarding the cookie unconditionally was the leak: a
  // logged-in admin simply browsing the site rendered drafts at their real URL. So we
  // forward the cookie AND the preview flag together, and ONLY when the incoming
  // request carries the signal; a normal public visit (no ?preview) sends neither and
  // gets the same published-only, draft-404 view an anonymous visitor gets. The
  // backend re-checks auth on the cookie, so an anon `?preview=1` still 404s a draft.
  // The route sets no Cache-Control, so a preview render is never cached for others.
  const preview = new URL(request.url).searchParams.get("preview") === "1";
  const url = preview ? `${apiUrl}${path}?preview=1` : `${apiUrl}${path}`;

  // BACKLOG-0137 — THE ONE READ ON THIS PAGE THAT CANNOT DEGRADE.
  //
  // Every other fetch in this file has a documented safe value and renders an honest, lesser
  // page without it. This one IS the page. That difference decides both the bound and what
  // happens when it fires:
  //
  //   · The bound is PAGE_FETCH_TIMEOUT_MS (10s), not the 1.5s the degrading reads use.
  //     Cutting a slow-but-working page short would convert load into a 504 — manufacturing
  //     outages, which is worse for a visitor than waiting. See `fetch-bounds`.
  //
  //   · When it DOES fire, the answer is 504, not 500. An unbounded await here used to hang
  //     the visitor's request indefinitely (undici's socket defaults are minutes); letting
  //     the abort simply propagate would reach the ErrorBoundary as a generic "Something
  //     went wrong", which tells the visitor we are broken when the truth is that our
  //     upstream did not answer. 504 is the accurate status, it keeps this out of the
  //     "our code threw" bucket in any log or monitor, and — unlike a 500 — it is honestly
  //     retryable. PQ-5.
  //
  // A CONNECTION-LEVEL failure (refused, reset, DNS) lands here too and is the same story
  // from the visitor's side: the page could not be fetched, and we are not pretending
  // otherwise. It was never handled before either — this function had no try/catch at all.
  let res: Response;
  try {
    res = await fetch(url, {
      headers: preview ? backendHeaders(request) : {},
      signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new Response("The site is taking too long to respond", {
      status: 504,
      statusText:
        "The site is taking too long to respond. Please try again in a moment.",
    });
  }

  if (!res.ok) {
    // REDIRECTS-01 (B-4): before an honest 404, ask whether this path was RETIRED —
    // the migration's 301 map (e.g. a flat BigCommerce URL whose product now lives at
    // /shop/<slug>). The order IS the live-pages-win guarantee (AC-R1.03): the map is
    // consulted only after the page fetch missed, so a redirect can never shadow real
    // content. A hit throws a 301 (permanent — search engines transfer the old URL's
    // equity, AC-R1.02); a miss falls through to the same 404 as before. This is NOT
    // redirect-to-home (AC-UPM03.04 still holds): only an exact stored rule redirects.
    if (res.status === 404) {
      const target = await resolveRedirect(apiUrl, request);
      if (target) throw redirect(target, 301);
    }
    // Thrown Response → React Router ErrorBoundary (isRouteErrorResponse). 404
    // status propagates to the response (behavior-contract C-1/C-3). No
    // redirect-to-home on a genuine miss (AC-UPM03.04).
    throw new Response("Page not found", {
      status: res.status === 404 ? 404 : res.status,
    });
  }
  const page = (await res.json()) as PageRead;

  // BIND-01 (2026-08-17): the site feed/gallery registries, fetched ONCE per render and
  // threaded through every builder below — feeds and galleries no longer live on `page`.
  const siteBindings = await fetchSiteBindings(apiUrl);

  // ADR-0029 — a `module`-mode page mounts an installed module surface. It short-circuits
  // BEFORE the pillar tail below, carrying its `module_key` so the route renders
  // <ModuleMount>.
  //
  // MOD-09 — it DOES assemble its own authored body. It used to return `html: ""` on the
  // reasoning that "the buffers are retained but ignored in module mode", and the cost of
  // that was a lie on the two highest-traffic pages a client has: the editor accepted copy
  // written on `/shop` or `/blog`, saved it, reported success, and rendered nothing at all
  // (PQ-5). It was noticed three times in five days before anyone filed it.
  //
  // The body goes ABOVE the module's surface (see routes/page.tsx) — the copy introduces the
  // index. Assembled by the SAME builders every other page uses, so scoped SCSS, the IIFE,
  // galleries, feeds and every block type behave identically here; a second assembly path
  // would be a second set of behaviours to keep in step.
  //
  // PILLAR COMPOSITION STAYS OFF, and that is the part of the early return that had to
  // survive: a module page's children are the MODULE's items, which the module renders. A
  // core child-list splice would show every post twice.
  if (page.page_mode === "module") {
    // Project the mount pillar's PUBLISHED children for the module to SSR (BLOG-04).
    // Published-only, unconditionally: a draft post must never appear in the public
    // index, even for an authenticated admin (Orly's draft obligation; drafts are
    // seen in the editor, not the public list). A draft /blog parent 404s entirely
    // above, so its children never reach here at all.
    let moduleChildren: ModuleChildPage[] = (page.children ?? [])
      .filter((c) => c.status === "published")
      .map((c) => ({
        slug: c.slug,
        title: c.title,
        createdAt: c.created_at,
        updatedAt: c.updated_at,
        // ALBUM-02 effective cover, carried GENERICALLY from the slim PageListItem the pillar
        // read already resolved (`resolve_card=True`, pages.py) — the SAME `card_*` the album
        // card grid renders. Free for every module that reads `childPages`: a storefront index
        // and a future events index light up with no per-module core code. Null-safe: a child
        // that resolved no cover carries null, and the module renders a coverless card.
        cardMediaId: c.card_media_id ?? null,
        cardFocalX: c.card_focal_x ?? null,
        cardFocalY: c.card_focal_y ?? null,
      }));
    // BLOG-09 — SERVER-SIDE WINDOWING for a module that opted in (`windowedIndex`). Instead of
    // shipping the whole published child set above (fine for a 3-post blog, an O(n) payload for a
    // 300-post one), fetch one bounded page from the module's `/index` endpoint using the
    // request's `?page`. Keyed on the generic registry flag, never a module name — core stays
    // module-agnostic (Providers/Ecom don't set the flag, so they keep the full projection and
    // are never probed). A fetch miss falls back to the full projection already computed above.
    let moduleChildrenTotal: number | undefined;
    let moduleChildrenPageSize: number | undefined;
    let moduleChildrenNavTags: ModuleNavTag[] | undefined;
    let moduleIndexView: ModuleIndexView | undefined;
    // BACKLOG-0128 — where this page's items sit in the whole list, for the ItemList node
    // below. 1 on an unwindowed mount (the projection IS the whole list).
    let itemListFirstPosition = 1;
    const moduleKey = page.module_key ?? null;
    if (moduleKey && moduleRegistry[moduleKey]?.windowedIndex) {
      const requestedPage = pageParamOf(request);
      // Forward EVERY `?tag=` so the SSR slice is the FILTERED (union) set when tag chips are
      // followed (`/blog?tag=a&tag=b`) — the honest server-side filter, working with JS disabled.
      const requestedTags = tagParamsOf(request);
      const window = await fetchModuleIndexWindow(
        apiUrl,
        moduleKey,
        requestedPage,
        requestedTags,
      );
      if (window) {
        moduleChildren = window.items;
        moduleChildrenTotal = window.total;
        moduleChildrenPageSize = window.pageSize;
        moduleChildrenNavTags = window.navTags;
        // From the page the endpoint SERVED, not the one requested: `?page=999` is clamped to
        // the last real page, and the ItemList must number what is on screen.
        itemListFirstPosition = (window.page - 1) * window.pageSize + 1;
        // BACKLOG-0207 — the module decides what THIS view is: its own title/description/
        // canonical, or a filter that names nothing in the set. The latter is an honest 404
        // (AC-UPM03.04: never a soft 200, never home). No redirect lookup first: the redirect
        // map is keyed on the PATH (`resolveRedirect`), and the path here is the live pillar,
        // which is never retired — a query-string alias is not something the map can hold.
        const viewHook = moduleRegistry[moduleKey]?.indexView;
        if (viewHook) {
          moduleIndexView = viewHook({
            pageSlug: page.slug,
            pageTitle: page.title,
            filterTags: requestedTags,
            page: window.page,
            navTags: window.navTags,
          });
          if (moduleIndexView.notFound) {
            throw new Response("Page not found", { status: 404 });
          }
        }
      }
    }
    // BACKLOG-0128 — the mount's index as an ItemList, from the SAME published projection
    // the module's Component renders (a storefront's cards, a blog's posts), so the machine
    // list cannot drift from the visible one — the album-pillar argument (ALBUM-03), applied
    // to every module mount without core naming one. The shop index used to emit only the
    // Organization node: the one page that lists every product said nothing about its list.
    // Items are the child page URLs (and covers); no Offer, no price — those stay on the
    // sellable pages, where the canonical Offer lives (M10 ruling).
    const moduleItemList = pillarItemList(
      page.slug,
      moduleChildren.map((c) => ({
        slug: c.slug,
        title: c.title,
        cardMediaId: c.cardMediaId ?? null,
        cardFocalX: c.cardFocalX ?? null,
        cardFocalY: c.cardFocalY ?? null,
        status: "published",
      })),
      jsonLdOrigin(),
      moduleChildrenTotal === undefined
        ? undefined
        : { firstPosition: itemListFirstPosition, total: moduleChildrenTotal },
    );
    // ecom09 — the module's OWN index read, server-side, so what it adds to its cards (a
    // storefront's prices) is in the SSR HTML rather than a client fetch after hydration.
    // Keyed on the generic registry hook, never a module name. A failed read renders the
    // index without it: the cards still list, the module decides what "no data" looks like.
    let moduleIndexData: unknown = undefined;
    const indexEntry = moduleKey ? moduleRegistry[moduleKey] : undefined;
    if (moduleKey && indexEntry?.indexData) {
      const identity = await resolveSiteIdentity(apiUrl);
      const base: ModuleServerContext = {
        siteName: identity.name,
        siteDomain: process.env.PUBLIC_SITE_DOMAIN ?? "",
        siteTimezone: identity.timezone,
        siteIconMark: identity.iconMark,
        apiUrl,
        pageReviews: [], // an index page is nobody's review target
        apiFetch: moduleApiFetchFor(apiUrl, request, preview, moduleKey),
      };
      try {
        moduleIndexData = await indexEntry.indexData(base, moduleChildren);
      } catch (err) {
        // The index still renders (the cards list without their extra), but a storefront
        // quietly losing its prices is exactly the failure that must not be silent.
        console.warn(
          `[render-page] ${moduleKey}.indexData failed for /${page.slug}:`,
          err,
        );
        moduleIndexData = undefined;
      }
    }
    // MOD-09 — the pillar's OWN authored content, through the same content_mode branch every
    // other page takes. An empty page assembles to empty strings, so a pillar with nothing
    // authored (today's overwhelmingly common case) is byte-for-byte what it was.
    const pillarBody =
      page.content_mode === "blocks"
        ? await assembleBlocksBody(apiUrl, page, slug, request, siteBindings)
        : await assembleCodeBody(apiUrl, page, slug, request, siteBindings);

    return {
      slug: page.slug,
      title: page.title,
      metaDescription: page.meta_description ?? null,
      ogTitle: page.og_title ?? null,
      subtitle: page.subtitle ?? null,
      html: pillarBody.html,
      css: pillarBody.css,
      iife: pillarBody.iife,
      parentSlug: page.parent_slug ?? null,
      isPillar: false,
      tags: (page.tags ?? []).map((t) => ({ slug: t.slug, name: t.name })),
      // MERGED, not replaced: a Section's FAQ or a feed's nodes are structured data the
      // author asked for, and they belong beside the WebPage node here exactly as they do on
      // a normal page (AC-MOD09.05).
      // BACKLOG-0500 — the mount's list is the page: a CollectionPage whose mainEntity is it.
      jsonLd: [
        ...pageNodeJsonLd(page, moduleItemList, undefined),
        ...(await ownEntityJsonLd(page, siteNameOf(apiUrl))),
        ...pillarBody.jsonLd,
      ],
      heroLayout: "simple_text",
      heroMediaId: null,
      heroFocalX: null,
      heroFocalY: null,
      heroPreview: null,
      coverMediaId: page.card_media_id ?? null,
      coverFocalX: page.card_focal_x ?? null,
      coverFocalY: page.card_focal_y ?? null,
      // The backend describes the HERO when there is one; this branch shares the cover instead
      // (heroMediaId null above), so its alt would describe the wrong picture → title.
      shareImageAlt: page.hero_media_id ? null : (page.share_image_alt ?? null),
      ogType: "website",
      // A module page's hero is forced to simple_text just above, so there is no hero
      // composition to project. Its BODY is assembled (MOD-09); only the hero is skipped.
      heroText: null,
      heroCode: null,
      moduleKey: page.module_key ?? null,
      // The pillar itself is the module's MOUNT, not one of its items — its own title is
      // what belongs in the band (unchanged), so it carries no owning-body module.
      bodyModuleKey: null,
      headInBody: false,
      moduleChildren,
      moduleChildrenTotal,
      moduleChildrenPageSize,
      moduleChildrenNavTags,
      moduleIndexView,
      moduleIndexData,
    };
  }

  // The single content_mode branch (AC-10): a page is EITHER the html/js/scss
  // buffers (Code mode — today's pipeline, every migrated page) OR an ordered
  // blocks[] (Blocks mode). Each builder returns the assembled body + scoped css +
  // iife js + jsonLd PRE-pillar; the shared pillar/return tail below runs on the
  // assembled body identically for both modes. Code mode is byte-for-byte today's
  // path (AC-1) — the branch adds zero behavior to it.
  const assembled =
    page.content_mode === "blocks"
      ? await assembleBlocksBody(apiUrl, page, slug, request, siteBindings)
      : await assembleCodeBody(apiUrl, page, slug, request, siteBindings);

  const children = toChildLinks(page.children);
  const isPillar = children.length > 0;
  // Projected ONCE: the render needs it, and so does the WebPage JSON-LD, which must
  // state the h1 the page actually carries rather than a second opinion about it.
  const heroView = heroTextViewOf(page.hero_text);
  // Only a Text Hero / Text Banner puts something other than the title in the h1; the page node
  // (WebPage, or the ProfilePage standing in for it) states it as `headline`.
  const h1Headline =
    page.hero_layout === "text_hero" || page.hero_layout === "text_banner"
      ? heroView?.headline
      : undefined;
  // Pillar wrapper: splice the system child list into the assembled body. The
  // composed list lives inside the same [data-page] wrapper, so scoped scss styles
  // it and the scoping guarantees hold (AC-UPM03.08). Runs on the assembled body
  // unchanged for both modes (composePillarHtml is untouched — scope note, BLOCKS-02).
  //
  // BLOCKS-13 AC-01: a citations block must render AFTER the child-page nav on a pillar
  // page, regardless of where the author placed it among the authored blocks. The nav is
  // spliced into (or appended after) `bodyWithoutCitationsHtml` exactly as before; the
  // citations block — lifted out by assembleBlocksBody — is appended past that, so it is
  // always the LAST thing in the pillar body. A non-pillar page reads `assembled.html`
  // instead, which still carries the citations block at its authored position, untouched.
  const html = isPillar
    ? composePillarHtml(
        assembled.bodyWithoutCitationsHtml,
        page.slug,
        children,
        page.card_aspect,
      ) + assembled.citationsBlockHtml
    : assembled.html;

  // The per-module context factory (ADR-0046 §2 + A1-T7). Null — and free — on a top-level
  // page or an instance with no participating module. `preview` is the SAME flag that
  // decided whether this page read could see a draft at all, so a module's read cannot be
  // more (or less) permissive than the render it belongs to (PQ-23). Each module's ctx is
  // scoped to its own namespace and cached, so its two seams still read product_ext once.
  // A PILLAR splices its child list into the body, so the "rest" half must carry that too —
  // otherwise a module placing both halves would drop the child list. Non-pillar pages pass
  // the assembled remainder unchanged.
  const bodyWithoutLead = isPillar
    ? composePillarHtml(assembled.bodyWithoutLeadHtml, page.slug, children, page.card_aspect)
    : assembled.bodyWithoutLeadHtml;
  const moduleCtxFor = await moduleRenderCtxFactoryFor(
    apiUrl,
    page,
    html,
    request,
    preview,
    siteBindings.galleries,
    siteBindings.mediaDimensions,
    assembled.leadBlockHtml,
    bodyWithoutLead,
    assembled.reviewNodes,
  );

  // ADR-0046 §1 — a module that OWNS this page's body (Ecom, for a product page under
  // /shop) renders it, receiving the body core just assembled as ctx.renderedBlocks
  // (slot 5 of the ADR-0044 fixed template). First non-null substitutes; `null` — no
  // installed module claims the page, or the claimant's extension read 404'd — falls
  // through to the normal body unchanged.
  const moduleBody = moduleCtxFor
    ? await moduleBodyFor(page, moduleCtxFor)
    : null;

  // ADR-0041 — a module (e.g. Blog) contributes typed structured data for a page it owns
  // (a post → BlogPosting). Core-generic: it merges whatever the installed modules claim;
  // `[]` for a page no module owns. Ordered AFTER the core WebPage/assembled nodes.
  const moduleJsonLd = moduleCtxFor
    ? await moduleJsonLdFor(page, moduleCtxFor)
    : [];

  // ALBUM-03 — the album index as machine-readable data (ItemList). Built from the
  // SAME `children` the card grid just rendered, so the human HTML and the structured
  // data cannot drift (PQ-5). Null — and therefore absent — on a non-pillar page, or
  // when every child is a draft.
  // BACKLOG-0500: it is the mainEntity of the pillar's CollectionPage (pageNodeJsonLd below).
  const cardList = isPillar
    ? pillarItemList(page.slug, children, jsonLdOrigin(), undefined, page.card_aspect)
    : null;

  return {
    slug: page.slug,
    title: page.title,
    metaDescription: page.meta_description ?? null,
    ogTitle: page.og_title ?? null,
    subtitle: page.subtitle ?? null,
    html: moduleBody?.html ?? html,
    css: assembled.css,
    iife: assembled.iife,
    parentSlug: page.parent_slug ?? null,
    isPillar,
    tags: (page.tags ?? []).map((t) => ({ slug: t.slug, name: t.name })),
    jsonLd: [
      // The page itself: a CollectionPage on a pillar, else a WebPage (BACKLOG-0500).
      ...pageNodeJsonLd(page, cardList, h1Headline),
      // BACKLOG-0149 — the page's OWN entity (a Person on a speaker page), beside WebPage
      // and before the body's nodes: the thing the page is about, then the things on it. A
      // ProfilePage stands in for the WebPage, so it states the same headline (m-4).
      ...(await ownEntityJsonLd(page, siteNameOf(apiUrl), h1Headline)),
      ...assembled.jsonLd,
      ...moduleJsonLd,
    ],
    heroLayout: page.hero_layout ?? "simple_text",
    heroMediaId: page.hero_media_id ?? null,
    heroFocalX: page.hero_focal_x ?? null,
    heroFocalY: page.hero_focal_y ?? null,
    heroPreview: page.hero_preview ?? null,
    coverMediaId: page.card_media_id ?? null,
    coverFocalX: page.card_focal_x ?? null,
    coverFocalY: page.card_focal_y ?? null,
    shareImageAlt: page.share_image_alt ?? null,
    ogType: ogTypeFromJsonLd(moduleJsonLd),
    heroText: heroView,
    heroCode: assembleHeroCode(page.hero_text, page.slug),
    moduleKey: null,
    bodyModuleKey: moduleBody?.moduleKey ?? null,
    headInBody: carriesPageHeadSlot(moduleBody?.html),
    moduleChildren: [],
  };
}

/** The site's name, read only when a node needs it (a Service's provider, BACKLOG-0500). */
function siteNameOf(apiUrl: string): () => Promise<string> {
  return async () => (await resolveSiteIdentity(apiUrl)).name;
}

/**
 * Render a top-level page (the `/` and `/[slug]` routes). The returned
 * `children` is non-empty iff this page is a pillar — the route decides
 * pillar-vs-plain render from that (AC-UPM03.01/.02).
 */
export async function renderPage(
  apiUrl: string,
  slug: string,
  request: Request,
): Promise<RenderedPage> {
  return fetchPage(apiUrl, `/api/pages/${slug}`, slug, request);
}

/**
 * Render a child page (the `/[parentSlug]/[childSlug]` route, UPM-03). Resolves
 * via the hierarchical endpoint (UPM-01 AC-UPM01.06). A child is rendered
 * scoped-in-chrome exactly like a normal page — NOT re-wrapped in the pillar
 * (AC-UPM03.03) — so the caller ignores `children` here (it is empty for a
 * child anyway, per the API contract).
 */
export async function renderChildPage(
  apiUrl: string,
  parentSlug: string,
  childSlug: string,
  request: Request,
): Promise<RenderedPage> {
  return fetchPage(
    apiUrl,
    `/api/pages/${parentSlug}/${childSlug}`,
    `${parentSlug}/${childSlug}`,
    request,
  );
}

// What other code reaches through this module besides the render: a module's server code builds
// its same-origin API fetch with this (module-placed-galleries.server.ts). BACKLOG-0233 moved it
// to render-page-module.server.ts; the import path stays here.
export { moduleApiFetchFor } from "./render-page-module.server";
