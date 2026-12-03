// media_id → same-origin serve URL. ONE definition for every renderer.
//
// This was copy-pasted four times (section-render, blockquote-render,
// gallery-render, and now the pillar card grid). Fowler's Rule of Three was met
// twice over, so ALBUM-03 extracts it rather than adding a fifth (PQ-4).
//
// The serve route resolves a bare uuid (`routers/media.py`: stem[-36:]) and is
// PUBLIC, so this needs no lookup and works for anonymous visitors. Relative on
// purpose — same-origin, CSP `img-src 'self'`.
//
// SAFETY — why encodeURIComponent here is not the whole story:
//   `encodeURIComponent` makes the id safe as a URL PATH SEGMENT. It does NOT make
//   the result safe to drop into HTML: callers must still run the returned string
//   through `escapeHtml` before interpolating it into `src="…"`, or an id
//   containing `"` would close the attribute. Both guards, every time — that is the
//   `section-render.ts` / `blockquote-render.ts` pattern, and it is the pattern
//   ALBUM-03's card cover is required to follow (Orly, AC-ALBUM03.03).
//   NEVER interpolate a media id into an inline-style `url("…")` — CSS has its own
//   escaping rules that neither of these two guards satisfies. See auto-memory
//   `reference_media_id_css_url_sink` and `components/hero/ImageHero.tsx`.

/** `media_id` → the same-origin serve path. Still needs `escapeHtml` before HTML interpolation. */
export function mediaSrc(mediaId: string): string {
  return `/api/media/${encodeURIComponent(mediaId)}`;
}

// The crop aspects the backend will actually produce.
//
// `routers/media.py` serves a crop ONLY for `ar ∈ CROP_ASPECTS` AND
// `w ∈ CROP_VARIANT_WIDTHS` (400, 900). Any other aspect OR width falls through to the
// plain responsive path and returns a **200 with an UNCROPPED image** — no 400, no
// warning, no error to catch. So a wrong aspect/width here is a silent aspect-ratio bug
// that unit tests and snapshots cannot see; only the decoded pixel ratio in a real
// browser catches it (Jen, E2E-2). Mirroring the backend constants (CROP_ASPECTS /
// CROP_VARIANT_WIDTHS in media.py) means the two can be diffed, not guessed.
//
//   CROP_ASPECT      "4x5" — portrait cover crop: og:image previews, hero mobile crop.
//   CARD_CROP_ASPECT "4x3" — pillar child-page card cover (ALBUM-03), John 2026-08-16.
//                            Its own allowlist entry rather than reusing CROP_ASPECT: the
//                            card's own box (`.tlr-page-card-media`) widened to 4:3 on
//                            2026-08-15 while og:image/hero-mobile stayed 4:5, so the two
//                            uses need to keep asking for different crops.
//   BODY_CROP_ASPECT "3x2" — landscape body crop: every COVER-fit inline Image block,
//                            uniform site-wide (gallery-render.fullWidthImg). A block set to
//                            "whole image" (fit=contain, BACKLOG-0201) asks for no aspect at
//                            all — it takes the plain `responsiveSrc` path at the same widths.
//   SQUARE_CROP_ASPECT "1x1" — the blog's square (BACKLOG-0179, John 2026-09-21): the
//                            index tiles and the cover in the post's fold.
export const CROP_ASPECT = "4x5" as const;
export const CARD_CROP_ASPECT = "4x3" as const;
export const BODY_CROP_ASPECT = "3x2" as const;
export const SQUARE_CROP_ASPECT = "1x1" as const;
//   WIDE_CROP_ASPECT "16x9" — a gallery or a pillar's cards set to film stills (BACKLOG-0499,
//                            lib/grid-aspect.ts, which also maps 4:5 and 1:1 onto the two above).
export const WIDE_CROP_ASPECT = "16x9" as const;
export const CROP_WIDTHS = [400, 900] as const;

// The UNCROPPED responsive widths (BACKLOG-0082). A different set from `CROP_WIDTHS` and
// deliberately not an alias for it: those two numbers are the widths at which the backend
// will honour an `ar=` CROP, and these are widths on the plain `?w=` path, drawn from
// `ALLOWED_VARIANT_WIDTHS = (300, 400, 600, 900, 1600)` in `core/images.py`.
//
// 600 IS THE ONE THAT EARNS ITS PLACE. A surface whose slot is ~416px CSS px has no candidate
// between 400 and 900, so a 1× desktop browser needs >400 and takes 900 — shipping a 900w file
// into a 416px box on every card. That is `pillar-slot.ts:77-95`'s regression exactly: srcset
// without a usable ladder moves the failure rather than fixing it, and looks correct either
// way. With 600 present, a phone takes 400, a desktop card takes 600, and a 2× phone takes 900.
export const RESPONSIVE_WIDTHS = [400, 600, 900] as const;

// A FIXED SLOT'S two exact widths, which is a different idea from the ladder above and is
// why it is a separate constant rather than two more entries in it. The event card's rail
// column is a fixed 440px, so its image has exactly two sizes it can ever need — 440 at 1×
// and 880 at 2× — and there is nothing for a browser to choose between. The ladder is
// candidates; this is the answer.
//
// Both are in `ALLOWED_VARIANT_WIDTHS` (core/images.py) and must stay there: an unlisted
// width does not fail, it serves the ORIGINAL. The two files are the one pair that has to
// move together, so each says so.
export const FIXED_SLOT_WIDTHS = [440, 880] as const;

// A VIDEO COVER's ladder (BACKLOG-0367). The frame is capped at the 720px reading measure
// (BACKLOG-0366), so 900 covers it at 1x and 1600 at 2x (1440); a 3x phone at ~390px wants
// ~1170 and also takes 1600. 600 is the 1x phone. The cover replaced a 480px YouTube
// thumbnail shown at ~4.5x, so the top rung is the point. All three are in
// `ALLOWED_VARIANT_WIDTHS` (core/images.py), pinned by test_media_variant_allowlist.py.
export const VIDEO_COVER_WIDTHS = [600, 900, 1600] as const;

// A 9:16 GALLERY FRAME's ladder (BACKLOG-0393). The frame is narrow: 40vh tall at 9/16 is ~200px
// on a desktop and ~190px on a phone, so the player's 600 floor would ship 3x the pixels at 1x.
// 300 is the 1x frame, 600 the 2x desktop and a 3x phone, 900 the largest frame at 3x. All three
// are in `ALLOWED_VARIANT_WIDTHS` (core/images.py), pinned by test_media_variant_allowlist.py.
export const VIDEO_SHORT_COVER_WIDTHS = [300, 600, 900] as const;

/** `media_id` + width → the same-origin serve URL for an UNCROPPED responsive rendition. */
export function responsiveSrc(
  mediaId: string,
  width:
    | (typeof RESPONSIVE_WIDTHS)[number]
    | (typeof FIXED_SLOT_WIDTHS)[number]
    | (typeof VIDEO_COVER_WIDTHS)[number]
    | (typeof VIDEO_SHORT_COVER_WIDTHS)[number],
): string {
  return `${mediaSrc(mediaId)}?w=${width}`;
}

// The logo-wall carousel's row heights (GALLERY-03) — 1x, 2x, 3x DPR.
// A WIDTH allowlist cannot bound this surface: a logo mark's aspect ratio is
// unpredictable (a wide wordmark and a near-square icon both belong on the same row),
// so the row is fixed on the HEIGHT axis instead and width is whatever falls out.
//
// 50 IS THE ROW HEIGHT. It is `height: 50px` on `.tlr-gallery-logo-image` in app.scss,
// and these three numbers are 1x/2x/3x of THAT — not of a number chosen here.
//
// This pair used to read [120, 240] and described 120 as the row height. It was not, and
// had not been since the CSS settled at 50px: a 1x device fetched a 120px-tall image for
// a 50px box. Measured on the real 22-logo wall, correcting it takes AVIF bytes from
// 250,536 -> 98,747 at DPR 1 and 421,623 -> 185,923 at DPR 2 (MEDIA-DIM, 2026-09-04).
//
// THREE files move together now, not two: this, ALLOWED_VARIANT_HEIGHTS in
// core/images.py, and the CSS declaration the numbers are derived from. Losing sight of
// the third is precisely how 120 drifted — same rule FIXED_SLOT_WIDTHS states above for
// its own backend twin, with the extra leg named.
export const LOGO_WALL_HEIGHTS = [50, 100, 150] as const;

/** `media_id` + height → the same-origin serve URL for a height-capped, width-auto rendition. */
export function heightSrc(
  mediaId: string,
  height: (typeof LOGO_WALL_HEIGHTS)[number],
): string {
  return `${mediaSrc(mediaId)}?h=${height}`;
}

// A media id looks like a uuid and nothing else. Anchored, hyphen-positional, hex-only.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An image URL → the media id it names, or `null` if it is not ours (BACKLOG-0082).
 *
 * WHY THIS EXISTS. A static feed's `image` is author-supplied and may legitimately be a third
 * party's artwork, which has no rendition to ask for — the same constraint ADR-0083 protected
 * `image_url` for. But when the URL IS ours, the id is already in it: `routers/media.py`
 * resolves a row by the trailing 36 characters of the filename stem, so
 * `/api/media/some-slug-<uuid>.png` carries everything a rendition request needs. The
 * information was never discarded here; nothing was asking.
 *
 * WHY THE SHAPE CHECK IS STRICT rather than a `startsWith("/api/media/")`. The extracted value
 * is interpolated into a URL that reaches the page. An unvalidated media id is a known sink in
 * this tree (`reference_media_id_css_url_sink`), so the id must LOOK like a uuid before it is
 * treated as one — and a non-match falls back to rendering the author's URL untouched, which
 * is the honest failure direction: the image still appears, it is simply not optimised.
 */
export function ownMediaIdFromUrl(url: string): string | null {
  if (!url.startsWith("/api/media/")) return null;
  const path = url.split("?")[0].split("#")[0];
  const file = path.slice("/api/media/".length);
  if (file.includes("/")) return null; // a deeper path is a different route, not a media file
  const stem = file.replace(/\.[a-z0-9]+$/i, "");
  const tail = stem.slice(-36);
  return UUID_RE.test(tail) ? tail.toLowerCase() : null;
}

/**
 * Build a cropped serve URL for a media id at one of the two allowlisted widths, in
 * one of the allowlisted aspects (default 4:5 cover), appending the focal point only
 * when it is actually set.
 *
 * Focal handling is deliberate: `null` means "auto-centre" to the backend, and
 * omitting the param is how you say that. Sending `fx=0.5` instead would pin the
 * value AND fragment the server-side crop cache (focal values are quantized into the
 * cache key), so an unset focal must stay unset.
 */
export function croppedSrc(
  mediaId: string,
  width: (typeof CROP_WIDTHS)[number],
  focalX?: number | null,
  focalY?: number | null,
  aspect:
    | typeof CROP_ASPECT
    | typeof CARD_CROP_ASPECT
    | typeof BODY_CROP_ASPECT
    | typeof SQUARE_CROP_ASPECT
    | typeof WIDE_CROP_ASPECT = CROP_ASPECT,
): string {
  let url = `${mediaSrc(mediaId)}?w=${width}&ar=${aspect}`;
  // Focal values are ENCODED, not interpolated raw (Orly L-1). TypeScript types them
  // `number`, but they arrive from JSON at runtime — and this is a shared primitive whose
  // own header tells callers "encodeURIComponent is not the whole story." Documenting one
  // guard while silently omitting it for two parameters is how the next caller gets bitten.
  // Non-finite values are dropped rather than sent as "NaN"/"Infinity", which the backend
  // would reject or quantize into a junk cache key.
  if (focalX != null && Number.isFinite(Number(focalX))) {
    url += `&fx=${encodeURIComponent(String(focalX))}`;
  }
  if (focalY != null && Number.isFinite(Number(focalY))) {
    url += `&fy=${encodeURIComponent(String(focalY))}`;
  }
  return url;
}

// ── BACKLOG-0215 — a pasted absolute media URL is saved RELATIVE ─────────────────────────
//
// An author copies an image address out of the browser (`http://localhost:8627/api/media/…`
// on a content instance, or `https://example.com/api/media/…` on the live site) and pastes it
// into a Code block or a code-mode page. Locally it loads, so nothing looks wrong — and then
// the export carries the dev address to production, where it is a broken image for every
// visitor (rockstarblends.com home, 2026-09-24). The fix is at the SAVE boundary: the path is
// what the author meant, the origin is an accident of where they copied it from.
//
// Rewritten: `/api/media/…` on a dev host (localhost, 127.0.0.1, 0.0.0.0, [::1], any port) or
// on one of `sameHosts` — this instance's own host(s). A media URL on any OTHER host is left
// alone: it may be a deliberate cross-site reference, and that is not ours to change. The
// import applies the same rule to dev hosts server-side (core/portability/dev_host.py) for
// anything saved before this existed.

const DEV_HOST = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d{1,5})?$/i;
// Group 1 = host[:port], group 2 = the path kept. The path ends where it ends inside an HTML
// attribute, a CSS url(...) or a JS string literal.
const ABSOLUTE_MEDIA_URL = /https?:\/\/([^/\s"'<>)\\]+)(\/api\/media\/[^\s"'<>)\\]*)/gi;

function relativizeString(value: string, sameHosts: ReadonlySet<string>): string {
  if (!value.includes("/api/media/")) return value;
  return value.replace(ABSOLUTE_MEDIA_URL, (whole, host: string, path: string) => {
    const h = host.toLowerCase();
    return DEV_HOST.test(h) || sameHosts.has(h) ? path : whole;
  });
}

/** Every string in `value` (recursively) with same-instance / dev-host absolute media URLs made
 *  relative. Pure; returns a new value and never mutates the input. `sameHosts` are compared
 *  as `host[:port]`, case-insensitively — pass `new URL(request.url).host` and the site's public
 *  domain. */
export function relativizeMediaUrls<T>(value: T, sameHosts: readonly string[]): T {
  const hosts = new Set(sameHosts.filter(Boolean).map((h) => h.toLowerCase()));
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return relativizeString(v, hosts);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  return walk(value) as T;
}
