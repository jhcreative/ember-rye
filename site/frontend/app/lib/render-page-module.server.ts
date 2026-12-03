// A module-mode page: its view, the gallery resolver and same-origin API fetch a module's render
// hooks get, the render context, and the module body / JSON-LD / site identity.
//
// Moved verbatim out of render-page.server.ts (BACKLOG-0233); behaviour unchanged.
import { CHROME_FETCH_TIMEOUT_MS } from "./fetch-bounds";
import { backendHeaders } from "./api.server";
import type {
  ModuleApiFetch,
  ModulePageRenderContext,
  ModulePageView,
  ModuleServerContext,
} from "../modules/types";
import { moduleRegistry } from "../modules/index";
import { moduleRenderContext } from "./module-render-context";
import { serializeJsonLd } from "./jsonld/serialize";
import { withFactsProperties } from "./facts-jsonld";
import { markSrc } from "./icon-mark";
import { wordmarkFrom } from "./site-name";
import { renderGallery, type GalleryRenderOptions, type MediaDimensionMap } from "./gallery-render";
import { carriesFeatureLayout, carriesFeatureLightbox, featureVariantOf } from "./feature-layout";
import type { GalleryBinding, PageRead } from "./render-page-common.server";

/**
 * The sanitized page projection both module seams receive (the ADR-0041 view, widened
 * with `id` by ADR-0046). ONE builder, so the body seam and the structured-data seam can
 * never disagree about what a module is shown. Callers gate on `page.parent_slug` first —
 * `parentSlug` is non-null in the view by that contract.
 */
function moduleViewOf(page: PageRead): ModulePageView {
  return {
    id: page.id,
    slug: page.slug,
    title: page.title,
    parentSlug: page.parent_slug!,
    parentModuleKey: page.parent_module_key ?? null,
    status: page.status,
    createdAt: page.created_at,
    updatedAt: page.updated_at,
    // BLOG-06 — the real publish date, threaded so BOTH the post-detail template's visible
    // date and a module's `datePublished` JSON-LD read one source (AC-10.02). Null on a draft.
    publishedAt: page.published_at ?? null,
    metaDescription: page.meta_description ?? null,
    // BLOG-07 — the email-free byline. We copy the backend's already-resolved
    // display-name PARTS (author_display_name) and NEVER `page.author`, which is the
    // operator's login email. This is the structural no-email guarantee (Orly B-5): the
    // email is a field on PageRead that simply is not threaded into the module view, so
    // no module can emit it. `byline.displayName` turns these parts into a name here.
    authorDisplayName: page.author_display_name ?? null,
    authorUrl: page.author_url ?? null, // BACKLOG-0582
    heroMediaId: page.hero_media_id ?? null,
    thumbnailMediaId: page.thumbnail_media_id ?? null,
    cardMediaId: page.card_media_id ?? null,
    shareImageCredit: page.share_image_credit ?? null, // BACKLOG-0342
    // BACKLOG-0403 — a feature-layout tag on the page (core's tags, one answer for the body
    // template and the listen row below).
    featureLayout: carriesFeatureLayout(page.tags),
    featureLightbox: carriesFeatureLightbox(page.tags), // BACKLOG-0503
    featureVariant: featureVariantOf(page.tags), // BACKLOG-0505
  };
}

// REMOVED (ECOM-GAL-01, 2026-08-06): `unplacedGalleryNames`. The view used to carry the
// page's gallery bindings core had NOT already emitted, and the one module that read it
// rendered the FIRST of them above the fold. That inferred an author's intent from an
// omission — placing a gallery in the body REMOVED it from the product fold — so the more
// explicit act silently produced the opposite result (PQ-5). A module that wants one of the
// page's galleries now stores WHICH ONE and asks for it by name; `renderGallery` always
// resolved any binding, so nothing here had to be replaced, only deleted.

/** Resolve ONE site gallery binding by name through core's shipped emitter. "" for an
 *  unknown or empty binding; the seam turns that into `null` (honest-empty). BIND-01
 *  (2026-08-17): takes the registry directly now, not a page — a gallery a module
 *  wants is looked up the same site-wide list every page's own placement resolves
 *  against, not a page-owned copy. */
function galleryResolverFor(
  galleries: GalleryBinding[],
  dims: MediaDimensionMap,
): (name: string, opts?: GalleryRenderOptions) => string {
  return (name: string, opts?: GalleryRenderOptions) => {
    const g = galleries.find((b) => b.name === name);
    return g ? renderGallery(g, dims, opts) : "";
  };
}

/** Methods `ctx.apiFetch` will perform. A page RENDER must never mutate (PQ-5). */
const MODULE_FETCH_METHODS = new Set(["GET", "HEAD"]);

/**
 * The ADR-0046 module read seam (`ctx.apiFetch`) — core performs the module's own
 * backend read so it inherits THIS render's draft-preview posture (AC-E2.09 / PQ-23).
 *
 * SECURITY (pedagogical — this is the draft-visibility boundary, D-03 / ADR-0037):
 * `preview` is computed ONCE by fetchPage from the explicit `?preview=1` signal, never
 * from cookie presence. Only when it is true do we (a) forward the session cookie and
 * (b) add `preview=1` to the module's read — and the backend still re-checks auth on
 * that cookie, so an anonymous `?preview=1` 404s a draft exactly as before. On a public
 * render the module's read is anonymous and published-only, and a module has no way to
 * ask for anything else: the flag is captured in this closure, not a parameter. The
 * module never receives the cookie value.
 *
 * The two refusals below are programming errors, not user input, so they THROW by name
 * rather than failing quietly: a module trying to write during a render, or to reach a
 * host other than this instance's backend, is a review-blocking defect that must not be
 * discoverable only in production.
 */
export function moduleApiFetchFor(
  apiUrl: string,
  request: Request,
  preview: boolean,
  moduleKey: string,
): ModuleApiFetch {
  // Route scope (A1-T7, Orly BP-6 SIGN condition): a module reads ONLY its own module
  // namespace. The registry key IS the API namespace segment (`blog` → /api/modules/blog/),
  // so the module's read authority matches its data ownership — the same principle ADR-0029
  // enforces for tables. Without this, the host guard below pins the HOST but not the ROUTE,
  // so a module on a preview render could GET any authenticated endpoint (e.g. /api/users,
  // the operator roster) carrying the forwarded cookie.
  const scope = `/api/modules/${moduleKey}/`;
  return (path: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (!MODULE_FETCH_METHODS.has(method)) {
      throw new Error(
        `[ADR-0046] ctx.apiFetch is read-only (GET/HEAD) — refused ${method} "${path}". ` +
          `A page render must never mutate.`,
      );
    }
    // Same-backend absolute path only. A leading "//" is protocol-relative (another
    // host), and anything without a leading "/" could carry a scheme — both would take
    // the forwarded session cookie off this instance's backend.
    if (!path.startsWith("/") || path.startsWith("//")) {
      throw new Error(
        `[ADR-0046] ctx.apiFetch takes a same-backend absolute path ("/api/…") — refused "${path}".`,
      );
    }
    const url = new URL(`${apiUrl}${path}`);
    // Check the NORMALISED pathname, not the raw path: `new URL` collapses `..`, so a
    // traversal like `/api/modules/blog/../../users` resolves to `/users` and is caught
    // here even though its prefix looked in-scope. The host is already pinned by apiUrl;
    // this pins the route to the module's own namespace.
    if (!url.pathname.startsWith(scope)) {
      throw new Error(
        `[ADR-0046] ctx.apiFetch is scoped to "${scope}*" — refused "${path}" ` +
          `(resolved to "${url.pathname}"). A module reads only its own namespace.`,
      );
    }
    const headers = new Headers(init?.headers);
    if (preview) {
      url.searchParams.set("preview", "1");
      for (const [k, v] of Object.entries(backendHeaders(request)))
        headers.set(k, v);
    }
    return fetch(url, { ...init, method, headers });
  };
}

/**
 * The ONE render context both module seams share (ADR-0046 §2 — "the render context
 * shared by `pageBody` and `pageJsonLd`"). Built once per page render and passed to both,
 * which buys three things:
 *
 *   - ONE /api/site-settings read per render, not one per seam;
 *   - the body and the JSON-LD physically cannot name the site differently;
 *   - a module can memoize its OWN extension read against the context's identity, so a
 *     product page performs exactly ONE product_ext read even though two seams need it
 *     (ADR-0044 §6 price parity, taken literally).
 *
 * Returns null — and does NO work at all — when the seams cannot fire: a top-level page
 * (both seams are child-page gated; a module page is always a child of its pillar), or an
 * instance whose registry declares neither hook (`{}`, or client-only modules). Zero cost
 * on the common path.
 *
 * Site identity: `siteName` is the EDITABLE Site Title (`site_settings.site_title`), falling
 * back to PUBLIC_SITE_NAME — the SAME resolution the root loader and the `/blog` index use
 * (`contact?.site_title || PUBLIC_SITE_NAME`). This is the codified "Site Title = one source"
 * invariant: a post's `publisher`/`author` name, the index's `Blog.publisher`, and the page
 * Organization node must all agree, so an operator who renames their site renames all three.
 * `siteDomain` stays env (PUBLIC_SITE_DOMAIN), matching the index.
 */
/** Builds a PER-MODULE render context on demand, cached by module key. Each module's
 *  `apiFetch` is scoped to its OWN namespace (A1-T7), so the context can no longer be one
 *  shared object. The cache guarantees a module's two seams (pageBody + pageJsonLd) receive
 *  the SAME ctx instance — the read-once memo (a module's read-once helper, keyed on ctx
 *  identity) still fires exactly once, preserving price parity (one product_ext read/SSR). */
type ModuleCtxFactory = (moduleKey: string) => ModulePageRenderContext;

export async function moduleRenderCtxFactoryFor(
  apiUrl: string,
  page: PageRead,
  renderedBlocks: string,
  request: Request,
  preview: boolean,
  // BIND-01 (2026-08-17): the site gallery registry, fetched ONCE in fetchPage and passed
  // down — `galleryResolverFor` no longer derives it from `page`.
  galleries: GalleryBinding[],
  // MEDIA-DIM: the intrinsic sizes for those galleries' media, from the same one read.
  // A module's gallery must reserve its boxes the same way a core-rendered one does.
  mediaDimensions: MediaDimensionMap,
  // The same body split at its lead section, for a template that places the lead
  // description somewhere other than the top of the flow (see ModulePageRenderContext).
  leadBlockHtml = "",
  bodyWithoutLeadHtml = renderedBlocks,
  // ECOM-REV-01 §6 — the displayed reviews' nodes on a review target, for the owning module
  // to nest under its Product (see ModuleServerContext.pageReviews).
  pageReviews: readonly Record<string, unknown>[] = [],
): Promise<ModuleCtxFactory | null> {
  if (!page.parent_slug) return null;
  const anyHook = Object.values(moduleRegistry).some(
    (e) => e.pageBody || e.pageJsonLd,
  );
  if (!anyHook) return null; // no participating module → no fetch, no context, no work
  // Resolve the render-wide identity ONCE (one /api/site-settings read), then vary only
  // the namespace-scoped apiFetch per module.
  const identity = await resolveSiteIdentity(apiUrl);
  const siteName = identity.name;
  const siteTimezone = identity.timezone;
  const siteDomain = process.env.PUBLIC_SITE_DOMAIN ?? "";
  const galleryResolver = galleryResolverFor(galleries, mediaDimensions);
  const cache = new Map<string, ModulePageRenderContext>();
  return (moduleKey: string) => {
    const hit = cache.get(moduleKey);
    if (hit) return hit;
    const base: ModuleServerContext = {
      siteName,
      siteDomain,
      siteTimezone,
      siteIconMark: identity.iconMark,
      apiUrl,
      // The module's own extension read, performed by core with THIS render's preview
      // posture (AC-E2.09/PQ-23) and scoped to the module's namespace (A1-T7).
      apiFetch: moduleApiFetchFor(apiUrl, request, preview, moduleKey),
      pageReviews,
    };
    const ctx = moduleRenderContext(
      base,
      renderedBlocks,
      galleryResolver,
      leadBlockHtml,
      bodyWithoutLeadHtml,
    );
    cache.set(moduleKey, ctx);
    return ctx;
  };
}

/**
 * The ADR-0046 §1 body-render seam — the render twin of `moduleJsonLdFor`. Core calls
 * every installed module's `pageBody`; the FIRST non-null result SUBSTITUTES for the body
 * core just assembled, and `null` falls through to normal rendering. Core hands the module
 * its own assembled body pre-escaped as `ctx.renderedBlocks` — slot 5 stays core's, so the
 * one XSS-critical rendering path (assembleBlocksBody/renderSection) never leaves core
 * (ADR-0046 §4).
 *
 * A CLAIM COLLISION — two modules non-null for one page — is a scaffold-config error (a
 * body is singular; at most one module owns a page's body). It THROWS rather than silently
 * picking one: a page rendering an arbitrary one of two claimed bodies is exactly the
 * dishonest system PQ-5 forbids, and a mis-scaffolded two-module instance must fail loudly
 * on its first product page, not quietly forever. Every provider is therefore called even
 * after one claims — a non-owning module returns null before doing any I/O (it self-claims
 * on the pillar slug first), so the collision check costs nothing.
 */
/**
 * ECOM-REV-01 — does an installed module call this page something a visitor can review?
 * Asked BEFORE the block stack is assembled (the reviews section needs to know as it renders),
 * so it is a pure predicate on the sanitized view, not the `pageBody` claim. Child pages only,
 * for the same reason every module seam is: a top-level page is nobody's item.
 */
export function isReviewTarget(page: PageRead): boolean {
  if (!page.parent_slug) return false;
  const view = moduleViewOf(page);
  return Object.values(moduleRegistry).some((e) => e.reviewTarget?.(view) === true);
}

/**
 * BACKLOG-0310 — does an installed module ask for a LISTEN ROW on this page's lead Section?
 * The render half of `leadListenRow` (the editor half is module-editor-tab's). Pure, child
 * pages only — the same shape as `isReviewTarget` above.
 */
export function hasLeadListenRow(page: PageRead): boolean {
  if (!page.parent_slug) return false;
  // BACKLOG-0403 — `featureLayout` restated as REQUIRED (the module view carries it optional),
  // from the same helper `moduleViewOf` uses, so the body template and the listen row agree.
  const view = { ...moduleViewOf(page), featureLayout: carriesFeatureLayout(page.tags) };
  return Object.values(moduleRegistry).some((e) => e.leadListenRow?.(view) === true);
}

export async function moduleBodyFor(
  page: PageRead,
  ctxFor: ModuleCtxFactory,
): Promise<{ html: string; moduleKey: string } | null> {
  const providers = Object.entries(moduleRegistry).filter(
    ([, e]) => e.pageBody,
  );
  if (providers.length === 0) return null;
  const view = moduleViewOf(page);
  let claimed: string | null = null;
  let claimedBy = "";
  for (const [key, entry] of providers) {
    // Each module gets its OWN namespace-scoped context (A1-T7); cached, so a module's
    // pageBody + pageJsonLd share one ctx and read product_ext once.
    const body = await entry.pageBody!(view, ctxFor(key));
    if (body === null || body === undefined) continue;
    if (claimed !== null) {
      throw new Error(
        `[ADR-0046] page body claim collision on "${page.slug}": modules ` +
          `"${claimedBy}" and "${key}" both returned a body. A page's body is singular — ` +
          `at most one installed module may own it. This is a scaffold-config error.`,
      );
    }
    claimed = body;
    claimedBy = key;
  }
  // The claiming KEY travels with the body (it was already computed for the collision
  // message). It is the render-side signal that this page is a module's ITEM rather than
  // an ordinary child page — which the chrome needs (RenderedPage.bodyModuleKey).
  return claimed === null ? null : { html: claimed, moduleKey: claimedBy };
}

/**
 * The ADR-0041 structured-data seam. A blog post is a CORE child page, so core cannot
 * hardcode "emit BlogPosting" — instead it calls EVERY installed module's `pageJsonLd`
 * for the page and merges what they return (the frontend mirror of the backend
 * `tag_syndication_providers()` aggregate seam). Each module claims the pages it owns and
 * returns typed schema.org nodes as PLAIN OBJECTS; core serializes + `<`-escapes them here
 * (serializeJsonLd), so the trust boundary — and the escape posture — never leaves core.
 */
export async function moduleJsonLdFor(
  page: PageRead,
  ctxFor: ModuleCtxFactory,
): Promise<string[]> {
  const contributors = Object.entries(moduleRegistry).filter(
    ([, e]) => e.pageJsonLd,
  );
  if (contributors.length === 0) return [];
  const view = moduleViewOf(page);
  // BACKLOG-0506 / v1.1.6 M-1: a page's Facts rows reach the node a module built for it, as
  // `additionalProperty`, when that node's type takes them (Product, Place; facts-jsonld.ts).
  // Core does it here because core holds the blocks: a module's view carries none, so the ecom
  // Product node gets the same rows the page's `<dl>` shows. Blocks are authoritative in blocks
  // mode only; a code-mode page states nothing from them.
  const blocks = page.content_mode === "blocks" ? (page.blocks ?? []) : [];
  const out: string[] = [];
  for (const [key, entry] of contributors) {
    // Same per-module scoped ctx as moduleBodyFor — `ctxFor(key)` returns the cached
    // instance, so a module's JSON-LD read reuses the body seam's extension-table read.
    // `await` — a data-carrying provider (Ecom) fetches its extension to build the node
    // (ADR-0046). A synchronous provider (Blog) resolves immediately. Core still owns the
    // serialize + `<`-escape (the trust boundary is unchanged).
    for (const node of (await entry.pageJsonLd!(view, ctxFor(key))) ?? []) {
      out.push(serializeJsonLd(withFactsProperties(node as { "@type"?: unknown }, blocks)));
    }
  }
  return out;
}

/**
 * The site identity a module's server hooks need: the display name for structured data —
 * the editable Site Title, else PUBLIC_SITE_NAME (the "Site Title = one source" resolution
 * the root loader uses) — and the site's IANA timezone.
 *
 * BOTH come from the ONE site-settings read this function already made, so carrying the
 * timezone costs no additional request. The timezone is null when unconfigured, and that
 * null is passed through rather than defaulted: a consumer that needs a zone must be able
 * to tell "unset" from a real value and say so (PQ-5) instead of silently rendering a
 * wrong local hour.
 *
 * Best-effort: any site-settings failure falls back to the env name with a null zone,
 * never a crash — this is chrome, not load-bearing.
 */
export async function resolveSiteIdentity(
  apiUrl: string,
): Promise<{ name: string; timezone: string | null; iconMark: string | null }> {
  const envName = process.env.PUBLIC_SITE_NAME ?? "";
  try {
    const res = await fetch(`${apiUrl}/api/site-settings`, {
      signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return { name: envName, timezone: null, iconMark: null };
    const settings = (await res.json()) as {
      site_title?: string | null;
      site_subtitle?: string | null;
      site_timezone?: string | null;
      icon_mark?: string | null;
    };
    return {
      // The COMBINED wordmark (ADR-0069) — a module's structured data must name the same
      // organisation the header, the footer and the <title> name. Resolved from the settings
      // this function already read, so the subtitle costs no extra request.
      name: wordmarkFrom(settings, envName),
      timezone: settings.site_timezone?.trim() || null,
      // The brand's mark at the rendition the header uses (BACKLOG-0195) — one asset, so a
      // module that draws it (the trust strip) draws the same mark the header does. It is a
      // TOP-LEVEL field of the settings read (`icon_mark`, beside `favicon_*`), the same one
      // root.tsx reads — the first cut looked under `contact` and every strip rendered bare.
      iconMark: markSrc(settings.icon_mark),
    };
  } catch {
    return { name: envName, timezone: null, iconMark: null };
  }
}
