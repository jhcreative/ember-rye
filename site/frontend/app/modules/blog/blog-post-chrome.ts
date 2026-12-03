// Blog post-detail chrome — the client TYPES + the SSR fetch helper (BLOG-10). Mirrors
// `modules/blog/backend/chrome.py:PostChromeOut`: the module owns its own types (its
// endpoints are NOT in the core OpenAPI — the ecom-api.ts / providers-api.ts posture), so
// this file has ZERO core import and unit-tests standalone.
//
// The post PAGE's chrome (tags → the filtered index, prev/next neighbours, related-by-tag) is a BOUNDED
// backend read (posts.py's point queries), fetched ONCE at SSR by the module's `pageBody` —
// off the mount payload, the same reason ecom's related list is a server read (PQ-1).

/** A post tag → its link back to the filtered blog index, `/{pillar}?tag={slug}` (AC-10.03,
 *  retargeted from the `/tag/{slug}` hub by BACKLOG-0199 AC-5). */
export interface PostTag {
  slug: string;
  name: string;
}

/** A neighbour / related post — a link target only (slug + title). */
export interface PostLink {
  slug: string;
  title: string;
}

/** The post-detail chrome payload. Honest-empty by shape: no tags/related → `[]`, no
 *  neighbour → `null` (the template renders no dead link / no empty heading). */
export interface PostChrome {
  tags: PostTag[];
  newer: PostLink | null;
  older: PostLink | null;
  related: PostLink[];
  /** The post's EFFECTIVE cover (thumbnail→hero→gallery→block, ALBUM-02) — the SAME source the
   *  index card shows, resolved server-side by `resolve_card_image`. Null → no featured image.
   *  UUID-shaped-or-null by construction (the backend UUID-guards every rung, Orly M-1). */
  cardMediaId: string | null;
  cardFocalX: number | null;
  cardFocalY: number | null;
  /** That cover's INTRINSIC pixels (BACKLOG-0204), both-or-neither: null when the media row's
   *  size is unknown. The fold reserves the picture's real box from them before it decodes. */
  cardWidth: number | null;
  cardHeight: number | null;
  /** The alt the author already wrote for that same picture where it is placed on the post
   *  (BACKLOG-0219) — the library stores none. Null → the fold falls back to the post title. */
  cardAlt: string | null;
  /** BACKLOG-0342 — that picture's caption and credit (with its link) from the library, each
   *  null when not written; shown under the cover. */
  cardCaption: string | null;
  cardCredit: string | null;
  cardCreditUrl: string | null;
}

/** The empty chrome — what a fetch failure or a 404 degrades to. The post still renders its
 *  byline + date + body (those come from the page view, not this read); only the tags/nav/
 *  related/cover are absent. Never a thrown render (a chrome hiccup must not 500 the whole post). */
export const EMPTY_POST_CHROME: PostChrome = {
  tags: [],
  newer: null,
  older: null,
  related: [],
  cardMediaId: null,
  cardFocalX: null,
  cardFocalY: null,
  cardWidth: null,
  cardHeight: null,
  cardAlt: null,
  cardCaption: null,
  cardCredit: null,
  cardCreditUrl: null,
};

/**
 * The featured cover's alt — BACKLOG-0219. The picture's own alt (the one its author wrote where
 * it is placed on the post, `chrome.cardAlt`), and the post title only when none exists: the
 * headline read a second time is not a description of the picture. The index TILE is not this
 * case — it sits beside its linked title, so it is decorative (`alt=""`, BlogIndex).
 */
export function featuredAlt(chrome: PostChrome, title: string): string {
  return chrome.cardAlt ?? title;
}

function textOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Structural mirror of core's `ModuleApiFetch` (ADR-0046) — declared locally so this file
 *  stays core-import-free (module tests run where `../../lib/*` does not resolve). */
export type ApiFetch = (path: string, init?: RequestInit) => Promise<Response>;

function isPostLink(v: unknown): v is PostLink {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.slug === "string" && typeof o.title === "string";
}

function isPostTag(v: unknown): v is PostTag {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.slug === "string" && typeof o.name === "string";
}

/**
 * Coerce an untrusted 200 body into a `PostChrome`. A 200 is not proof of shape — `pageBody`
 * renders these links straight into HTML, so a malformed field must degrade to empty, never
 * throw inside the render (a throw in `pageBody` takes down the WHOLE post SSR, not just the
 * chrome — the ecom `isProductRead` lesson). Unknown members are dropped, not trusted.
 */
export function normalizePostChrome(body: unknown): PostChrome {
  if (typeof body !== "object" || body === null) return EMPTY_POST_CHROME;
  const o = body as Record<string, unknown>;
  return {
    tags: Array.isArray(o.tags) ? o.tags.filter(isPostTag) : [],
    newer: isPostLink(o.newer) ? o.newer : null,
    older: isPostLink(o.older) ? o.older : null,
    related: Array.isArray(o.related) ? o.related.filter(isPostLink) : [],
    // The cover (ALBUM-02) rides the same untrusted-200 discipline: a non-string media_id → null
    // (the backend already UUID-guards, but a 200 is not proof of shape); a non-finite focal → null
    // (croppedSrc would drop it anyway, but keep the type honest). Snake_case wire → camelCase.
    cardMediaId: typeof o.card_media_id === "string" ? o.card_media_id : null,
    cardFocalX: finiteOrNull(o.card_focal_x),
    cardFocalY: finiteOrNull(o.card_focal_y),
    // The cover's intrinsic pair (BACKLOG-0204) is BOTH-OR-NEITHER. These two numbers end up in
    // a `style` attribute and in `width`/`height` attributes, so only a positive safe integer
    // passes — a 200 is not proof of shape, and `width="-1"` has reached public markup before
    // (Orly, F-3 on the media_dimensions sidecar). One side missing drops both: half a ratio
    // is not a ratio, and a guessed side would reserve a box of the wrong shape.
    ...coverSize(o.card_width, o.card_height),
    // BACKLOG-0219 — rendered into an `alt` attribute (the html tag escapes it); a non-string
    // or blank value is not an alt, so it degrades to null and the title stands in.
    cardAlt:
      typeof o.card_alt === "string" && o.card_alt.trim() ? o.card_alt.trim() : null,
    // BACKLOG-0342 — text for a <figcaption> (the html tag escapes it) and an href, which must
    // ALSO pass `safeCreditHref` at render: the server checks it on PATCH, but an import writes
    // the column raw, so the link is re-checked where it becomes an attribute.
    cardCaption: textOrNull(o.card_caption),
    cardCredit: textOrNull(o.card_credit),
    cardCreditUrl: textOrNull(o.card_credit_url),
  };
}

/**
 * The cover's intrinsic pair, IF the box the fold reserves from it is provably the box the
 * loaded picture will occupy (BACKLOG-0204) — else null, and the fold renders as it always did.
 *
 * The loaded cover's width is its density-corrected natural width, capped by the column and by
 * the 400px height cap. For a source at least as wide as the LARGEST rendition in the srcset
 * (`minWidth` — the seam passes its 900w candidate), every candidate the browser can pick is a
 * true downscale, so the natural width IS the `sizes` slot on every device, and the stylesheet
 * can write that geometry before a byte arrives (blog-post.scss, `.tlr-post-featured-img`).
 * A narrower source is served at its own width under a wider descriptor, so its natural width
 * depends on which candidate the device's DPR picked: CSS cannot know it, and a box computed
 * without it would be a DIFFERENT size from today's picture — a design change, not a timing
 * fix. Those covers keep today's behaviour until the owner decides how a small cover should
 * sit in the fold (reported on the ticket). `minWidth` is a parameter so this file keeps its
 * zero-core-import posture (the widths live in core's media-url).
 */
export function reservableCoverSize(
  chrome: Pick<PostChrome, "cardWidth" | "cardHeight">,
  minWidth: number,
): { width: number; height: number } | null {
  const { cardWidth: width, cardHeight: height } = chrome;
  if (width === null || height === null || width < minWidth) return null;
  return { width, height };
}

/**
 * BACKLOG-0518 — the size pair the cover's template sends, by composition. The IMAGE-LED cover
 * (0505) is drawn at `min(100%, cover-cap × w / h)` (blog-post.scss), a width CSS writes from the
 * pair alone: its box never depends on the source's natural width or the device's DPR, which is
 * the reason 0204 gave for holding the pair back from a source narrower than the largest
 * rendition. So an image-led cover sends the pair whenever both halves are known, and reserves
 * its box before a byte arrives (PQ-33); a narrow source shifted the page by its whole height
 * (CLS 0.50 at 768 on hrh-v116). The text-led fold and the plain post keep 0204's rule, unchanged.
 */
export function featuredCoverSize(
  chrome: Pick<PostChrome, "cardWidth" | "cardHeight">,
  imageLed: boolean,
  minWidth: number,
): { width: number; height: number } | null {
  return reservableCoverSize(chrome, imageLed ? 0 : minWidth);
}

/** A positive safe integer from an untrusted JSON value, else null. */
function positiveIntOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;
}

/** The cover's intrinsic pair, both-or-neither (see `normalizePostChrome`). */
function coverSize(
  width: unknown,
  height: unknown,
): { cardWidth: number | null; cardHeight: number | null } {
  const w = positiveIntOrNull(width);
  const h = positiveIntOrNull(height);
  return w !== null && h !== null
    ? { cardWidth: w, cardHeight: h }
    : { cardWidth: null, cardHeight: null };
}

/** A finite number from an untrusted JSON value, else null (a NaN/Infinity/string focal is
 *  dropped rather than passed to the crop URL, matching `croppedSrc`'s own guard). */
function finiteOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * Fetch one post's chrome via the module endpoint (SSR seam). Takes `ctx.apiFetch`, NOT a bare
 * `fetch(apiUrl + path)`: the endpoint is preview-aware (a draft post's tags read back under an
 * authenticated preview render, PQ-23), and `apiFetch` is what forwards this render's preview
 * posture + is namespace-scoped. Fail-soft: any non-200, a network error, or a malformed body
 * → `EMPTY_POST_CHROME`, so the post always renders its body + byline even if the chrome read
 * misses (DOD-5 honest-empty).
 */
export async function fetchPostChrome(apiFetch: ApiFetch, postSlug: string): Promise<PostChrome> {
  try {
    const res = await apiFetch(
      `/api/modules/blog/posts/${encodeURIComponent(postSlug)}/chrome`,
    );
    if (!res.ok) return EMPTY_POST_CHROME;
    return normalizePostChrome(await res.json());
  } catch {
    return EMPTY_POST_CHROME;
  }
}
