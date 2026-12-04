// System-rendered photo-gallery markup (GALLERY-01 / ADR-0021).
//
// The governing rule (capability PRD §2): text that overlays an image is REAL
// DOM text, never baked into the pixels. So unlike feeds — where the AUTHOR writes
// the loop markup and the system only emits JSON-LD — here the SYSTEM owns the
// markup: it renders semantic <figure>/<figcaption> from the stored binding, so
// the overlay caption, the content `alt`, and the keywords are all crawlable,
// AT-legible DOM text by construction. The author never hand-writes gallery HTML
// (clients never touch code), so the AEO discipline can't be gotten wrong.
//
// PLACEMENT (ADR-0021 Decision 6): a gallery is referenced by a single
// `{{gallery.NAME}}` token in the page html (NOT a `{{#…}}` loop — the system,
// not the author, supplies the body). If a defined gallery has no placeholder, its
// block is auto-appended to the page body — the no-code common case ("mostly one
// per page"). Editor placement UX is the next pass (John).
//
// SAFETY: every interpolated value is HTML-escaped (`escapeHtml`) before it lands
// in markup — author text (alt/caption/keywords/credit) is admin/agency-trusted
// (ADR-0005) but surfaces on a PUBLIC page, so it goes through escaped substitution,
// exactly like feed-template's `{{field}}`. `href` and `media_id` were already
// shape-validated at the API edge (schemas/galleries). This does not widen the
// trust boundary. (escapeHtml is now the shared lib/html-escape primitive — the
// Rule of Three fired at the fourth copy; extracted 2026-06-23, BLOCKS-05.)

import type { components } from "./api/types.gen";
import { escapeHtml } from "./html-escape";
import { zoomTriggerLabel } from "./gallery-zoom-label";
import { intrinsicOf, intrinsicSizeAttrs, type MediaDimensionMap } from "./media-dimensions";
import {
  BODY_CROP_ASPECT,
  CROP_WIDTHS,
  LOGO_WALL_HEIGHTS,
  croppedSrc,
  heightSrc,
  mediaSrc,
  responsiveSrc,
} from "./media-url";
import { sliderRail } from "./slider";
import { MQ_MOBILE } from "./breakpoints";
import { aspectAttr, boxOf, cropTokenOf, gridAspectOf, type GridAspect } from "./grid-aspect";

type GalleryBinding = components["schemas"]["GalleryBinding"];

// media_id → same-origin serve URL, shared with the section/blockquote/pillar-card
// renderers (`media-url.ts`, extracted at ALBUM-03 — PQ-4).

// The thumbnail `sizes`: the browser picks a crop width per display size and DPR. The lightbox
// loads the bare original (data-zoom-src), full size.
const THUMB_SIZES = `${MQ_MOBILE} 92vw, 360px`;

// Every slide and grid image is the SERVER crop of its aspect at the two crop widths, with the
// box stating the crop's own ratio (lib/grid-aspect.ts), so the box is reserved before decode and
// the file is the shape the box shows (PQ-33). BACKLOG-0499 did this for 4:5, 1:1 and 16:9;
// BACKLOG-0509 gives the default 4:3 the same path (John, 2026-11-23: "Fix it in v1.1.6"). Before
// it, 4:3 served the uncropped `?w=` rendition, trimmed by `object-fit`, in a box that app.scss
// left 300px tall at every width.
//
// UNCROPPED is the one exception, and the caller asks for it: a product's picture is never cropped
// (John, 2026-09-08; v1.1.6 cold review B-1, John 2026-11-24: "Product stays uncropped"). The
// ecom fold's gallery takes the plain `?w=` ladder, the whole photo, inside the box its own sheet
// reserves (sellable.scss: a square, `contain`). Content galleries keep 0509's true 4:3 crop.
const UNCROPPED_WIDTHS = [300, 400, 600, 900] as const;

/** How a caller asks for one gallery. `uncropped`: the whole file, never an `ar=` crop. */
export type GalleryRenderOptions = {
  uncropped?: boolean;
  /** BACKLOG-0568: the page's first media block. Stamped `data-first-screen`, which app.scss never defers. */
  firstScreen?: boolean;
};

function responsiveImg(
  mediaId: string,
  alt: string,
  aspect: GridAspect = "4:3",
  uncropped = false,
): string {
  const base = mediaSrc(mediaId);
  if (uncropped) {
    const srcset = UNCROPPED_WIDTHS.map((w) => `${base}?w=${w} ${w}w`).join(", ");
    return (
      `<img class="tlr-gallery-image" src="${escapeHtml(base)}?w=400" ` +
      `srcset="${escapeHtml(srcset)}" sizes="${THUMB_SIZES}" width="400" height="300" ` +
      `alt="${escapeHtml(alt)}" loading="lazy" data-zoom-src="${escapeHtml(base)}" />`
    );
  }
  const token = cropTokenOf(aspect);
  const { w, h } = boxOf(aspect);
  const [w1, w2] = CROP_WIDTHS;
  const src1x = croppedSrc(mediaId, w1, null, null, token);
  const srcset = `${src1x} ${w1}w, ${croppedSrc(mediaId, w2, null, null, token)} ${w2}w`;
  return (
    `<img class="tlr-gallery-image" src="${escapeHtml(src1x)}" ` +
    `srcset="${escapeHtml(srcset)}" sizes="${THUMB_SIZES}" width="${w}" height="${h}" ` +
    `alt="${escapeHtml(alt)}" loading="lazy" data-zoom-src="${escapeHtml(base)}" />`
  );
}

// `media_id -> intrinsic pixel size` (MEDIA-DIM). Lives in `media-dimensions.ts` with the one
// F-4 coercion every producer shares; re-exported so this module's callers keep one import.
export type { MediaDimensionMap };

// The logo-wall carousel's image (GALLERY-03). HEIGHT-capped, not width-capped —
// LOGO_WALL_HEIGHTS is 1x/2x/3x of the row's own `height: 50px`; width is whatever each
// logo's own aspect ratio produces, so `width: auto` in CSS is load-bearing (app.scss's
// `.tlr-gallery[data-layout="logos"]` rule). No data-zoom-src — a logo wall has no
// lightbox (John: "no links, read only"), so there is nothing to zoom into and no reason
// to ship the bare original.
//
// TWO THINGS DEPEND ON KNOWING THE SOURCE'S SIZE, and both are why `dims` is threaded
// all the way down here from the site-settings read:
//
//  1. THE RESERVED BOX. `?h=` preserves each logo's own aspect, so no single declared
//     width is right for a wall of mixed marks — and with none declared the browser
//     reserves a ZERO-width box for every logo until its bytes land (measured: all 22 on
//     johnhiemstra.com). Emitting the INTRINSIC source pair gives the UA an aspect ratio;
//     with `height: 50px; width: auto` it then computes the real width up front. Verified
//     in a browser with image bytes stalled: reserved width equals post-load width on
//     22/22 logos, and 0/22 without the attributes. So John's "aspect ratio is variable -
//     fixed height, width auto" needs NO CSS change — this implements it.
//
//     The intrinsic pair, not the rendition's (e.g. 1207x300, not 483x120): it is the
//     exact ratio with no rounding drift, and it does not have to change when the ladder
//     does. Only the ratio is consumed — CSS still sizes the element.
//
//  2. THE SRCSET RUNGS. `resize_to_height` never upscales: ask for a rung taller than the
//     source and the route serves the ORIGINAL. Two of johnhiemstra.com's own logos are
//     shorter than the old 120 rung, so they shipped their raw PNGs — 38,975 B and
//     26,643 B, the heaviest images on the wall and heavier than most of the page's
//     photographs. Filtering rungs to what the source can actually satisfy turns those
//     into 10,044 B and 5,364 B. A logo with unknown dimensions keeps the full ladder,
//     which is exactly today's behaviour.
// HOW MANY LOGOS ARE FETCHED BEFORE THE READER HAS DONE ANYTHING (John, 2026-09-11).
//
// Six, and the rest are promoted by `logo-marquee-enhance.ts` once the page has loaded and
// the strip is within reach. Six is John's number and it is a sound one: it is more than any
// viewport shows at once at a 50px row height, so the strip is never partially blank at
// first paint, and at this rung a logo is a few KB, so six is a rounding error against the
// page's own images.
const LOGO_EAGER_COUNT = 6;

// The marker the enhancer promotes. An explicit attribute rather than "every img in the
// strip": the first six are deliberately eager and must not be touched, and a selector that
// says what it means cannot drift out of step with the count above.
export const LOGO_DEFERRED_ATTR = "data-marquee-deferred";

/** Emit one logo image. `eager` decides whether it is fetched at first paint or waits for
 *  the enhancer to promote it — see LOGO_EAGER_COUNT and the marquee block below. */
function logoImg(
  mediaId: string,
  alt: string,
  dims: MediaDimensionMap,
  eager: boolean,
): string {
  const size = dims[mediaId];
  // LOGO_WALL_HEIGHTS is ordered 1x, 2x, 3x, so the index IS the DPR descriptor.
  const rungs = LOGO_WALL_HEIGHTS.map((h, i) => ({ h, dpr: i + 1 })).filter(
    ({ h }) => !size || size.height >= h,
  );
  // A source shorter than even the 1x rung still needs a src: keep the base rung and let
  // the route do what it already does — serve the original rather than upscale.
  const usable = rungs.length > 0 ? rungs : [{ h: LOGO_WALL_HEIGHTS[0], dpr: 1 }];
  const src = heightSrc(mediaId, usable[0].h);
  const srcset = usable.map(({ h, dpr }) => `${heightSrc(mediaId, h)} ${dpr}x`).join(", ");
  // COERCED, not interpolated raw (Orly, F-4) — `intrinsicSizeAttrs` carries the guard and
  // its reasoning, shared with the contain Image block and the Section figure.
  const box = intrinsicSizeAttrs(mediaId, dims);
  // `fetchpriority="low"` on the deferred ones is belt-and-braces: they are already behind
  // the load event, and this keeps them behind real content even in a browser that decides
  // to start a lazy image early.
  const load = eager
    ? `loading="eager"`
    : `loading="lazy" fetchpriority="low" ${LOGO_DEFERRED_ATTR}=""`;
  return (
    `<img class="tlr-gallery-logo-image" src="${escapeHtml(src)}" ` +
    `srcset="${escapeHtml(srcset)}" ${box}alt="${escapeHtml(alt)}" ${load} />`
  );
}

// Full-width Image-block renditions (BLOCKS-05, BACKLOG-0201). An inline Image block has
// TWO fits, chosen per block (`ImageBlock.fit`, John 2026-09-22):
//
// COVER — the default, and every block saved before 0201. A UNIFORM landscape shape —
// BODY_IMAGE_ASPECT (3:2) — served by the SAME server-side crop route the covers use
// (`croppedSrc` → `/api/media/{id}?w&ar=3x2`). The browser downloads a SMALL, already-cropped
// rendition (400 or 900 wide) instead of the full-aspect original + a client-side object-fit
// discard (BP-3/PQ-3 — no over-fetch). The two crop widths mirror the backend's
// CROP_VARIANT_WIDTHS (400/900), so a non-allowlisted width can never be requested here (that
// would silently serve an UNCROPPED image — see media-url.ts). The crop is always CENTRE
// (0.5,0.5): ImageBlock carries no focal point. The cost is real — a portrait loses its top
// and bottom (measured on rsb-991: 96 of 96 body images cropped, the worst keeping 39% of its
// height) — which is why it is no longer the only choice.
//
// CONTAIN ("whole image" in the editor) — the picture at its own shape, capped at 60vh. The
// SAME two widths on the plain `?w=` path with NO `ar`, so the rendition is the uncropped
// image and nothing new has to be generated. What makes this more than dropping a parameter
// is that the three statements COVER makes all agree with each other — the `ar` request, the
// 900x600 stamped on the <img>, and `aspect-ratio: 3/2` in app.scss — so all three change
// together here, or the image letterboxes inside a box that lies about its shape.
const BODY_IMAGE_ASPECT = BODY_CROP_ASPECT; // "3x2" — the uniform body-image crop
const [BODY_WIDTH_1X, BODY_WIDTH_2X] = CROP_WIDTHS; // 400, 900 — mirror the backend

// `sizes`: the body slot is the content column up to the crop's larger width, then
// fixed. We advertise the 900-band as the max so a wide desktop slot resolves to the
// 900 crop (or the 400 crop on a narrow/1× slot) — never a non-allowlisted width.
// The 900 here is the CROP WIDTH, not a breakpoint (BACKLOG-0056 count): the slot is the
// viewport until the viewport is wider than the larger crop, then it is the crop.
const BODY_IMAGE_SIZES = `(max-width: ${BODY_WIDTH_2X}px) 100vw, ${BODY_WIDTH_2X}px`;

/** The fit an Image block renders with — the generated contract's own union (DOD-2), so a
 *  third fit added to the schema is a type error here rather than a silent cover. */
export type ImageFit = components["schemas"]["ImageBlock"]["fit"];

// A contain image's intrinsic pair is `intrinsicOf` (media-dimensions.ts) — the one F-4
// coercion the logo wall and the Section figure use too.

function fullWidthImg(
  mediaId: string,
  alt: string,
  fit: ImageFit = "cover",
  dims: MediaDimensionMap = {},
): string {
  // `data-zoom-src` is the bare original in BOTH fits (AC-4): the lightbox always opens the
  // whole picture at full detail, whatever the page shows inline.
  const zoom = mediaSrc(mediaId);
  if (fit === "contain") {
    const src1x = responsiveSrc(mediaId, BODY_WIDTH_1X);
    const src2x = responsiveSrc(mediaId, BODY_WIDTH_2X);
    const srcset = `${src1x} ${BODY_WIDTH_1X}w, ${src2x} ${BODY_WIDTH_2X}w`;
    // The TRUE intrinsic pair from the dimension map (the page read's `media_dimensions`
    // sidecar), so the box the browser reserves before decode is the box it ends with.
    // Only the ratio is consumed — the figure's width rule in app.scss sizes the element.
    //
    // UNKNOWN DIMENSIONS emit NO width/height at all, deliberately. The alternative — the
    // cover path's 900x600 — would claim 3:2 for an image that is by definition not being
    // cropped to 3:2, and a wrong reserved box is worse than none: it reflows AND it says
    // something false first. Without the pair the image still renders whole and capped
    // (app.scss's contain rules do not depend on it); it just reflows once on decode, which
    // is what every body image did before MEDIA-DIM. In practice this is a media row whose
    // backfill has not run (`backfill_media_dimensions`), not a steady state.
    const size = intrinsicOf(mediaId, dims);
    const box = size ? `width="${size.w}" height="${size.h}" ` : "";
    return (
      `<img class="tlr-image-img tlr-image-img--contain" src="${escapeHtml(src1x)}" ` +
      `srcset="${escapeHtml(srcset)}" sizes="${BODY_IMAGE_SIZES}" ` +
      box +
      `alt="${escapeHtml(alt)}" loading="lazy" data-zoom-src="${escapeHtml(zoom)}" />`
    );
  }
  // COVER — centre-cropped. The default src is the smaller crop; the srcset lets the
  // browser pull the 900 crop at 2× DPR / a wide slot.
  const src1x = croppedSrc(mediaId, BODY_WIDTH_1X, null, null, BODY_IMAGE_ASPECT);
  const src2x = croppedSrc(mediaId, BODY_WIDTH_2X, null, null, BODY_IMAGE_ASPECT);
  const srcset = `${src1x} ${BODY_WIDTH_1X}w, ${src2x} ${BODY_WIDTH_2X}w`;
  return (
    `<img class="tlr-image-img" src="${escapeHtml(src1x)}" ` +
    `srcset="${escapeHtml(srcset)}" sizes="${BODY_IMAGE_SIZES}" ` +
    // The intrinsic box in CSS pixels, 3:2 — matching `.tlr-image-img`'s own
    // `aspect-ratio: 3 / 2` in app.scss and the `ar=3x2` crop the server already performs,
    // so all three agree. Deliberately the 900 crop and not the 400 one that `src` names:
    // 3:2 at 400 is 266.67px, which is not an integer, while 900x600 is exact — and
    // `BODY_IMAGE_SIZES` caps the slot at 900px, so this is also the true maximum box.
    // Only the ratio is consumed by the browser; `width: 100%; height: auto` still sizes it.
    `width="900" height="600" ` +
    `alt="${escapeHtml(alt)}" loading="lazy" data-zoom-src="${escapeHtml(zoom)}" />`
  );
}

/**
 * Render ONE gallery binding to a trusted, fully-escaped html string. Returns ""
 * for a gallery with no items — we never emit empty chrome that claims content
 * the page doesn't have (PQ-5, same honesty as feed-jsonld returning null).
 */
export function renderGallery(
  g: GalleryBinding,
  dims: MediaDimensionMap = {},
  opts: GalleryRenderOptions = {},
): string {
  const items = Array.isArray(g.items) ? g.items : [];
  if (items.length === 0) return "";

  const title = (g.title ?? "").trim();
  const heading = title ? `<h2 class="tlr-gallery-title">${escapeHtml(title)}</h2>` : "";

  // data-layout drives the CSS presentation (slide track / grid wall / logo strip);
  // data-lightbox tells the enhancer whether to wire zoom and gates the hover effect.
  const layout = g.layout === "grid" ? "grid" : g.layout === "logos" ? "logos" : "slide";

  // LOGOS is a read-only strip — no link wrap, no caption overlay, no credit line, no
  // lightbox (John, 2026-08-17: "no links, read only typical type of deal"). Ignores
  // `lightbox` entirely rather than reading it: a logo mark is a fact, not editorial
  // content, so there is nothing this binding could ever be asked to zoom into.
  // A copy of the logo list. `eagerCount` is how many of ITS OWN items are fetched at first
  // paint — the visible copy takes LOGO_EAGER_COUNT, the off-screen clone takes none.
  const logoLis = (eagerCount: number) =>
    items
      .map(
        (it, i) =>
          `<li class="tlr-gallery-item">${logoImg(it.media_id, it.alt ?? "", dims, i < eagerCount)}</li>`,
      )
      .join("");

  const lightbox = layout === "logos" ? "off" : g.lightbox === false ? "off" : "on";
  // A logo strip has no box to crop to (fixed height, width auto), so it never takes one. Nor
  // does an uncropped gallery: its caller's sheet owns the box, so it states no `data-aspect`.
  const uncropped = opts.uncropped === true;
  const aspect = layout === "logos" || uncropped ? "4:3" : gridAspectOf(g.aspect);

  const lis =
    layout === "logos"
      ? logoLis(LOGO_EAGER_COUNT)
      : items
          .map((it, i) => {
            const img = responsiveImg(it.media_id, it.alt ?? "", aspect, uncropped);
            // Caption = the editorial OVERLAY on the image (scrim). The image runs
            // edge-to-edge in the figure; the caption sits on it.
            const caption = (it.caption ?? "").trim();

            // Optional link wraps only the image. When lightbox is on the enhancer
            // intercepts the click to zoom; with lightbox off the link navigates.
            //
            // An UNLINKED item with lightbox on gets a real <button> around the image
            // (BACKLOG-0318): ARIA forbids role="button" on the <figure>, and a role on the
            // figure also flattened its figcaption into the control's name. Rendered here,
            // never injected — React re-syncs this container and wipes injected nodes (D-15).
            const href = (it.href ?? "").trim();
            const figureImg = href
              ? `<a class="tlr-gallery-link" href="${escapeHtml(href)}">${img}</a>`
              : lightbox === "on"
                ? `<button type="button" class="tlr-gallery-zoom-trigger" aria-haspopup="dialog" ` +
                  `aria-label="${escapeHtml(zoomTriggerLabel(caption, it.alt ?? "", i + 1, items.length))}">` +
                  `${img}</button>`
                : img;

            const figcaption = caption
              ? `<figcaption class="tlr-gallery-caption">${escapeHtml(caption)}</figcaption>`
              : "";

            // Keywords are NOT rendered on-page (removed 2026-06-18, John) — they remain
            // in the binding and still feed the ImageGallery JSON-LD (machine-readable
            // AEO), just no visible tag chrome on the gallery.
            const credit = (it.credit ?? "").trim();
            const creditEl = credit
              ? `<p class="tlr-gallery-credit">${escapeHtml(credit)}</p>`
              : "";

            // figure = the image block (edge-to-edge image + overlay caption); an
            // optional credit sits quietly below.
            return (
              `<li class="tlr-gallery-item">` +
              `<figure class="tlr-gallery-figure">${figureImg}${figcaption}</figure>` +
              creditEl +
              `</li>`
            );
          })
          .join("");

  const label = title ? ` aria-label="${escapeHtml(title)}"` : ' aria-label="Photo gallery"';
  // SLIDE and LOGOS both ride the ONE slider rail (John, 2026-07-30 for slide; 2026-08-17
  // extends it to logos — a logo wall is a CAROUSEL, it reads as a strip, not a wall) — the
  // same server-rendered arrows and the same edge fades every feed slider carries, instead
  // of a bespoke control set. Its `<ul>` IS the track, so it uses `sliderRail` and keeps its
  // list semantics (see slider.ts).
  //
  // Server-rendered, and that is the point beyond consistency: the gallery's arrows used to be
  // INJECTED by the enhancer into a React `dangerouslySetInnerHTML` container — the exact
  // pattern D-15 proved unreliable, because React re-syncs that container and wipes injected
  // nodes. Born `is-hidden`, so a no-JS reader still sees no dead controls.
  //
  // GRID mode alone gets no rail: a wall of images does not scroll, and a rail there would be
  // chrome for a gesture that does not exist (PQ-5).
  const track = `<ul class="tlr-gallery-grid tlr-slider-track">${lis}</ul>`;

  // LOGOS IS A MARQUEE, NOT A CLICK-CAROUSEL (John, 2026-09-10).
  //
  // It rode the shared arrow rail from 2026-08-17, and the arrows were the wrong control for
  // this content: `scrollByCard` advances by one card's width, and a logo `<li>` is narrow, so
  // a click moved the strip a token distance. John: "clicks are uniquely unrewarding due to
  // way distance moved is calculated per item." Correct — and not fixable by tuning the step,
  // because a logo wall has no discrete "next item" a reader is trying to reach. It is a
  // continuous strip of facts, so it scrolls continuously and needs no pointer chrome at all.
  //
  // The list is emitted TWICE. The animation translates the track by exactly -50%, so the
  // second copy has arrived where the first began at the moment the keyframe loops — the seam
  // is invisible and the loop is infinite with no JS scheduling anything. The clone is
  // `aria-hidden` with its items removed from the a11y tree: a screen reader hears each logo
  // once, which is the honest count.
  //
  // The strip itself is the pause control (`tabindex="0"`, `role="button"`, `aria-pressed`),
  // not a separate button. WCAG 2.2.2 requires a mechanism to pause motion that starts
  // automatically and runs past 5s; "click anywhere in the block" is that mechanism, and
  // making the block focusable is what keeps it reachable without a pointer (PQ-6). The
  // arrows it replaces WERE keyboard-operable, so shipping click-only would have been a
  // regression traded for a nicer look.
  const marquee =
    `<div class="tlr-logo-marquee" tabindex="0" role="button" aria-pressed="false"` +
    ` aria-label="Logo strip: activate to pause or resume the scrolling">` +
    `<div class="tlr-logo-marquee-track">` +
    `<ul class="tlr-gallery-grid">${logoLis(LOGO_EAGER_COUNT)}</ul>` +
    `<ul class="tlr-gallery-grid" aria-hidden="true">${logoLis(0)}</ul>` +
    `</div>` +
    `</div>`;

  const body =
    layout === "grid"
      ? `<ul class="tlr-gallery-grid">${lis}</ul>`
      : layout === "logos"
        ? marquee
        : sliderRail(track, "Previous images", "Next images");
  return (
    `<section class="tlr-gallery" data-gallery="${escapeHtml(g.name)}" data-layout="${layout}" data-lightbox="${lightbox}"${aspectAttr(aspect)}${label}${opts.firstScreen ? ' data-first-screen=""' : ""}>` +
    heading +
    body +
    `</section>`
  );
}

/**
 * Render a single inline image as an accessible full-width `<figure>` — the Image
 * block's inline-single (`media_id`) variant (BLOCKS-05 / AC-3/AC-6/AC-7). It is a
 * FULL-WIDTH block (not a gallery thumbnail), so it uses `fullWidthImg` — the block's
 * chosen FIT (BACKLOG-0201): the uniform 3:2 server crop by default, or the whole image at
 * its own shape capped at 60vh — NOT the gallery `responsiveImg` thumbnail set (the two
 * slots draw at different sizes — AC-7). The escaping primitive is shared (PP-8/PQ-4); the
 * render path differs because the composition differs. `alt` is required at the edge
 * (non-empty when media_id is set, schemas/blocks) and escaped inside `fullWidthImg`.
 * Optional `title`/`caption` are full-width Image fields (ADR-0023 ⟐), rendered as escaped
 * DOM text — the caption as a real `<figcaption>` in reading order after the `<img>`,
 * never baked into pixels (AC-3). Returns "" for a missing media_id (honest empty, never
 * chrome).
 *
 * THE CAPTION IS CENTRED UNDER THE PHOTO, in both fits (John, 2026-09-22: "make image
 * captions in single image panel always centered under photo"). Under COVER the photo spans
 * the column, so centring in the figure is centring under the photo. Under CONTAIN a portrait
 * is narrower than the column, so the FIGURE is sized to the image (the `--tlr-image-w/-h`
 * pair below feeds `.tlr-image-figure--contain`'s width in app.scss) and the caption wraps at
 * the image's width, not the column's. The pair rides on the figure as custom properties
 * rather than a computed width because the 60vh cap is CSS's to apply — only the browser
 * knows the viewport.
 */
export function renderInlineImage(
  mediaId: string,
  alt: string,
  title?: string | null,
  caption?: string | null,
  fit?: ImageFit | null,
  dims: MediaDimensionMap = {},
): string {
  if (!mediaId) return "";
  // Absent or null is a block stored before BACKLOG-0201 (the backend fills the default on
  // read, but a caller holding an older shape may not have), and it means COVER — only an
  // explicit "contain" opts out of the crop.
  const contain = fit === "contain";
  const img = fullWidthImg(mediaId, alt, contain ? "contain" : "cover", dims);
  const t = (title ?? "").trim();
  const heading = t ? `<h2 class="tlr-image-title">${escapeHtml(t)}</h2>` : "";
  const c = (caption ?? "").trim();
  const figcaption = c
    ? `<figcaption class="tlr-image-caption">${escapeHtml(c)}</figcaption>`
    : "";
  // Integers by construction (`intrinsicOf` coerces), so the style attribute cannot carry
  // anything but two numbers. Absent when the pair is unknown: the figure then falls back to
  // the column width (see app.scss) and the image is still whole and capped.
  const size = contain ? intrinsicOf(mediaId, dims) : null;
  const figureAttrs = contain
    ? ` class="tlr-image-figure tlr-image-figure--contain"` +
      (size ? ` style="--tlr-image-w: ${size.w}; --tlr-image-h: ${size.h}"` : "")
    : ` class="tlr-image-figure"`;
  return (
    `<section class="tlr-image">` +
    heading +
    `<figure${figureAttrs}>${img}${figcaption}</figure>` +
    `</section>`
  );
}

/**
 * Expand every gallery binding into `html`. A gallery with a `{{gallery.NAME}}`
 * placeholder replaces it in place; one without a placeholder is auto-appended to
 * the page body in binding order (ADR-0021 Decision 6). Literal token replacement
 * (split/join) — never a regex over author input. Empty galleries render nothing.
 */
export function expandGalleries(
  html: string,
  galleries: GalleryBinding[],
  dims: MediaDimensionMap = {},
): string {
  let out = html;
  const appended: string[] = [];
  for (const g of galleries) {
    const markup = renderGallery(g, dims);
    if (!markup) continue;
    const token = `{{gallery.${g.name}}}`;
    if (out.includes(token)) {
      out = out.split(token).join(markup);
    } else {
      appended.push(markup);
    }
  }
  return appended.length ? `${out}\n${appended.join("\n")}` : out;
}
