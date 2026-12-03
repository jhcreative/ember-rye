// What the render fetches besides the page: feed data, the site's bindings, tag counts, the
// ?page / ?tag params, a module index window, and the child links a pillar lists.
//
// Moved verbatim out of render-page.server.ts (BACKLOG-0233); behaviour unchanged.
import { CHROME_FETCH_TIMEOUT_MS } from "./fetch-bounds";
import { featuredPages, type FeaturedPage } from "./featured-page";
import type { ModuleChildPage, ModuleNavTag } from "../modules/types";
import { type ChildLink } from "./pillar-slot";
import { type FeedDataView } from "./feed-template";
import { type MediaDimensionMap } from "./gallery-render";
import type {
  FeedBinding,
  GalleryBinding,
  PageListItem,
  TagRead,
} from "./render-page-common.server";

/**
 * Fetch one feed binding's data from the same-origin internal endpoint. The
 * endpoint resolves the URL from the site's stored binding (SSRF boundary) — we
 * pass only the binding name, never a URL. Returns null on any failure; the
 * caller treats a null feed as "no items" (honest empty state).
 *
 * BIND-01 (2026-08-17): no page address anymore — feeds are a site-level registry
 * now (routers/integrations.py), so a page no longer needs to identify itself to
 * ask for one. The endpoint still accepts `page_slug`/`parent_slug` for backward
 * compatibility with any existing admin-authored custom JS, but ignores them.
 */
export async function fetchFeedData(
  apiUrl: string,
  name: string,
  count?: number | null,
): Promise<FeedDataView | null> {
  const params = new URLSearchParams({ name });
  // BACKLOG-0090 — a page BLOCK's own "Show N" overrides the binding's default count.
  // Without this the backend pre-truncates to the binding default before the block-level
  // window (`block.count ?? binding.count`, below) ever gets a say, so raising a block's
  // Show above the binding's own count silently did nothing.
  if (count != null) params.set("count", String(count));
  try {
    const res = await fetch(`${apiUrl}/api/feeds/data?${params.toString()}`, {
      signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return (await res.json()) as FeedDataView;
  } catch {
    return null;
  }
}

/** What one site-settings read yields to the renderer (BIND-01, + MEDIA-DIM's sidecar). */
export type SiteBindings = {
  feeds: FeedBinding[];
  galleries: GalleryBinding[];
  mediaDimensions: MediaDimensionMap;
};

/** The best-effort fallback. Empty registries render an empty wall, never a crash. */
const EMPTY_SITE_BINDINGS: SiteBindings = {
  feeds: [],
  galleries: [],
  mediaDimensions: {},
};

/**
 * Fetch the site-level feed and gallery registries ONCE (BIND-01, 2026-08-17).
 * Called once per render (fetchPage) and threaded through — feeds and galleries
 * used to be `page.feeds` / `page.galleries`; they now live on `/api/site-settings`,
 * the same singleton `resolveSiteIdentity` above already reads for other fields.
 * Best-effort, same posture as `resolveSiteIdentity`: any failure yields empty
 * registries rather than a crash — chrome, not load-bearing to the page existing.
 */
export async function fetchSiteBindings(apiUrl: string): Promise<SiteBindings> {
  try {
    const res = await fetch(`${apiUrl}/api/site-settings`, {
      signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return EMPTY_SITE_BINDINGS;
    const settings = (await res.json()) as {
      feeds?: FeedBinding[];
      galleries?: GalleryBinding[];
      media_dimensions?: MediaDimensionMap;
    };
    return {
      feeds: Array.isArray(settings.feeds) ? settings.feeds : [],
      galleries: Array.isArray(settings.galleries) ? settings.galleries : [],
      // MEDIA-DIM: rides on the read this function ALREADY makes — the docstring above
      // and `resolveSiteIdentity`'s both promise one /api/site-settings read per render,
      // and this keeps that promise rather than adding a second call for two integers.
      mediaDimensions:
        settings.media_dimensions &&
        typeof settings.media_dimensions === "object"
          ? settings.media_dimensions
          : {},
    };
  } catch {
    return EMPTY_SITE_BINDINGS;
  }
}

/**
 * Fetch the site's tags once and build a `slug → published-page count` map for the Tags
 * block chips. We use PUBLISHED_COUNT (not usage_count) so the chip shows the honest number
 * a visitor can actually reach via the tag hub (PQ-5). Called only when a page carries a
 * Tags block. Any failure → an empty map (chips render with a 0 count, never a 500).
 */
export async function fetchTagCounts(apiUrl: string): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  try {
    const res = await fetch(`${apiUrl}/api/tags`, {
      signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return map;
    const tags = (await res.json()) as TagRead[];
    for (const t of tags) map.set(t.slug, t.published_count);
  } catch {
    // honest empty — no counts rather than a broken render
  }
  return map;
}

/**
 * BACKLOG-0447 AC-5 — the pages a film's "Featured in" may resolve to: the PUBLIC page list (no
 * cookie is forwarded, so it is published-only, whoever is viewing). Read once per render and only
 * when a film names a page. Any failure → no pages, so nothing is linked (honest-empty).
 */
export async function fetchFeaturedPages(apiUrl: string): Promise<FeaturedPage[]> {
  try {
    const res = await fetch(`${apiUrl}/api/pages`, { signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS) });
    return res.ok ? featuredPages(await res.json()) : [];
  } catch {
    return [];
  }
}

/**
 * BLOG-09 — the 1-based `?page` the visitor requested, lower-bounded to 1 (a bad/absent/≤0
 * value → page 1). The BACKEND clamps the upper bound (to the last real page), so an
 * out-of-range `?page` still resolves to a real slice — the SSR page and the client's
 * `Page X of Y` agree without the loader needing to know the total first.
 */
export function pageParamOf(request: Request): number {
  const raw = new URL(request.url).searchParams.get("page");
  const n = raw ? parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

/**
 * The `?tag=` taxonomy filter(s) on the request — ALL repeated values, as a de-duped list. An
 * ADDITIVE filter surface (the blog's multi-select tag chips: `/blog?tag=a&tag=b`) sends the param
 * repeated; core relays EVERY value to the windowed module's `/index` fetch so the SSR slice is the
 * union, working with JS disabled. Generic and module-agnostic: core neither knows nor imposes the
 * combine semantics (OR/AND) — the MODULE endpoint owns that, and validates each slug; core just
 * forwards the raw values (as query params, never a path). Each value is trimmed; empties and
 * duplicates are dropped. An empty list means "no filter" (the unfiltered window).
 */
export function tagParamsOf(request: Request): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of new URL(request.url).searchParams.getAll("tag")) {
    const trimmed = raw.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * BLOG-09 — one bounded, published-only page of a windowed module's index, fetched from the
 * module's own `GET /api/modules/<key>/index?page=N` (the server-side replacement for shipping
 * the whole child set to the mount). Module-agnostic: the key comes from the page, the shape is
 * a fixed contract. Returns null on any miss so the caller falls back to the full-child
 * projection — an honest degrade, never a 500 on the index. Only called for a module that
 * opted in (`ModuleEntry.windowedIndex`), so a module without this endpoint is never probed.
 */
export async function fetchModuleIndexWindow(
  apiUrl: string,
  moduleKey: string,
  page: number,
  tags: string[],
): Promise<{
  items: ModuleChildPage[];
  total: number;
  page: number;
  pageSize: number;
  navTags: ModuleNavTag[];
} | null> {
  try {
    // Forward ALL taxonomy filter values (`?tag=`, possibly repeated) so a windowed module can SSR
    // a FILTERED slice — the honest, no-JS server-side filter behind the blog index's tag chips
    // (`/blog?tag=a&tag=b`): the slice, the total, and thus the pager all reflect the filter. The
    // module's `/index` endpoint owns the COMBINE semantics (published-only, OR-union across the
    // tags); core just relays each param verbatim, staying module-agnostic. Empty → the unfiltered
    // window as before. Each value is url-encoded and re-emitted as its own repeated `&tag=`.
    const tagQs = tags.map((t) => `&tag=${encodeURIComponent(t)}`).join("");
    const res = await fetch(
      `${apiUrl}/api/modules/${moduleKey}/index?page=${page}${tagQs}`,
      {
        signal: AbortSignal.timeout(CHROME_FETCH_TIMEOUT_MS),
      },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      items: {
        slug: string;
        title: string;
        published_at: string | null;
        created_at: string;
        updated_at: string;
        // ALBUM-02 effective cover — the windowed module's /index supplies it (a windowed
        // module owns its own endpoint; blog resolves it via core's `_resolve_card_image`).
        // Optional so a windowed endpoint that predates the cover still parses (→ null).
        card_media_id?: string | null;
        card_focal_x?: number | null;
        card_focal_y?: number | null;
      }[];
      total: number;
      // The page the endpoint ACTUALLY served. It clamps an out-of-range request to the last
      // real page, so this — never the request's `?page` — is what any position math uses.
      page: number;
      page_size: number;
      // BACKLOG-0199 — the vocabulary of the windowed SET (the terms its items carry), which
      // the mount's filter nav renders. Optional: a windowed endpoint that declares none is a
      // mount with no filter nav, not an error.
      nav_tags?: ModuleNavTag[];
    };
    return {
      items: body.items.map((i) => ({
        slug: i.slug,
        title: i.title,
        publishedAt: i.published_at ?? null,
        createdAt: i.created_at,
        updatedAt: i.updated_at,
        cardMediaId: i.card_media_id ?? null,
        cardFocalX: i.card_focal_x ?? null,
        cardFocalY: i.card_focal_y ?? null,
      })),
      total: body.total,
      page: body.page,
      pageSize: body.page_size,
      navTags: Array.isArray(body.nav_tags) ? body.nav_tags : [],
    };
  } catch {
    return null;
  }
}

export function toChildLinks(children: PageListItem[] | undefined): ChildLink[] {
  // Backend returns children already ordered by sort_order (UPM-01); we preserve
  // that order — no client-side re-sort (Tufte: don't re-derive what the source
  // already settled).
  //
  // ALBUM-03 widened this projection from {slug,title} to carry the resolved card
  // cover. `card_media_id`/`card_focal_*` (ALBUM-02) already ride `children[]` on
  // the pillar read, so the card grid costs NO extra request and no N+1 — we were
  // simply discarding the fields. `card_*` is the EFFECTIVE cover (thumbnail → hero
  // → gallery → block → null); `thumbnail_*` is the authored value and belongs to
  // the editor (ALBUM-04), not to this render.
  if (!Array.isArray(children)) return [];
  return children.map((c) => ({
    slug: c.slug,
    title: c.title,
    cardMediaId: c.card_media_id ?? null,
    cardFocalX: c.card_focal_x ?? null,
    cardFocalY: c.card_focal_y ?? null,
    summary: c.meta_description ?? null,
    status: c.status,
  }));
}
