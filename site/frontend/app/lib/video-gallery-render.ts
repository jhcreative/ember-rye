// Video gallery render (BACKLOG-0393, ADR-0112's amendment). A strip of YouTube films: the image
// gallery's slide rail carrying ADR-0112's player instead of photographs, or (BACKLOG-0433) the
// same films in a grid like the image gallery's.
//
// COMPOSED, NOT COPIED. Three things already exist once in Tailor and this module only arranges
// them: the rail is `sliderRail` (slider.ts — the server-rendered arrows born `is-hidden`, the edge
// fades, `slider-enhance` wiring), each frame is the single player's facade (the same
// `.tlr-video-frame` / `.tlr-video-play` / `.tlr-video-poster` / `.tlr-video-play-glyph` classes
// and the same `data-youtube-id` contract, so the black stage, the 64px chip, the focus ring and
// the whole-frame hit area are inherited, not restated), and a press opens the film in the house
// lightbox (video-lightbox.ts). `video-render.ts` is deliberately NOT edited: AC-9 pins its bytes.
//
// NOTHING THIRD-PARTY AT REST (AC-1): no iframe, no script. The only possible third-party byte is
// YouTube's cookieless poster for a 16:9 film with no cover; a 9:16 film with no cover is a black
// stage with its title (John's ruling 3: never a 4:3 thumbnail cropped to a sliver), so a 9:16
// gallery reaches no third party at all.
//
// SECURITY: the edge bounded every id to ^[A-Za-z0-9_-]{11}$; a film whose id fails the same test
// here is dropped (defence in depth against a tampered store), and every value is `esc()`'d on
// emit — titles and captions are DOM text, never markup; a cover id goes through `responsiveSrc`
// (encodeURIComponent) and then `esc()`.

import type { components } from "./api/types.gen";
import { NO_FEATURED, watchLink, type FeaturedResolver } from "./featured-page";
import { escapeHtml as esc } from "./html-escape";
import { pointerSvgMarkup } from "./pointer-svg";
import { responsiveSrc, VIDEO_COVER_WIDTHS, VIDEO_SHORT_COVER_WIDTHS } from "./media-url";
import { MQ_MOBILE } from "./breakpoints";
import { showsTitle } from "./section/video";
import { sliderRail } from "./slider";
import { YOUTUBE_ID_RE } from "./youtube";

type VideoGalleryBlock = components["schemas"]["VideoGalleryBlock"];
type VideoGalleryFilm = components["schemas"]["VideoGalleryItem"];
type Aspect = "16:9" | "9:16";

// The cover's ladder and `sizes`, per aspect. The frame is far smaller than the 720px single
// player, so the player's `sizes` would over-fetch 2–3x. 480px and 240px are the frames at a
// 900px-tall window (30vh × 16/9 and 40vh × 9/16 — the vh caps in app.scss), the widest a common
// desktop shows; below the mobile breakpoint a frame is at most 86% (16:9) or about half (9:16)
// of the viewport. The intrinsic pair states the ratio, so the slot is reserved before decode.
const COVER: Record<Aspect, { widths: readonly (300 | 600 | 900 | 1600)[]; sizes: string; box: string }> = {
  "16:9": {
    widths: VIDEO_COVER_WIDTHS,
    sizes: `${MQ_MOBILE} 86vw, 480px`,
    box: `width="1600" height="900"`,
  },
  "9:16": {
    widths: VIDEO_SHORT_COVER_WIDTHS,
    sizes: `${MQ_MOBILE} 50vw, 240px`,
    box: `width="900" height="1600"`,
  },
};

function coverImg(mediaId: string, aspect: Aspect, alt: string): string {
  const { widths, sizes, box } = COVER[aspect];
  const srcset = widths.map((w) => `${responsiveSrc(mediaId, w)} ${w}w`).join(", ");
  return (
    `<img class="tlr-video-poster" src="${esc(responsiveSrc(mediaId, widths[1]))}" ` +
    `srcset="${esc(srcset)}" sizes="${sizes}" ${box} alt="${alt}" loading="lazy" decoding="async" />`
  );
}

/** The poster a film shows at rest: its own cover, else the gallery's, else the honest fallback. */
function poster(film: VideoGalleryFilm, galleryCover: string, aspect: Aspect, title: string): string {
  const alt = title ? esc(title) : "";
  const cover = (film.cover_media_id ?? "").trim() || galleryCover;
  if (cover) return coverImg(cover, aspect, alt);
  if (aspect === "16:9") {
    // ADR-0035's poster, exactly as the single player emits it.
    return (
      `<img class="tlr-video-poster" src="${esc(`https://i.ytimg.com/vi/${film.youtube_id}/hqdefault.jpg`)}" ` +
      `width="480" height="360" alt="${alt}" loading="lazy" decoding="async" />`
    );
  }
  // 9:16 without a cover: the black stage (the frame's own background) with the title set on it.
  // aria-hidden because the button already announces the title once, in its name.
  return title ? `<span class="tlr-video-gallery-stage-title" aria-hidden="true">${esc(title)}</span>` : "";
}

function renderFilm(film: VideoGalleryFilm, galleryCover: string, aspect: Aspect, featured: FeaturedResolver): string {
  const id = film.youtube_id.trim();
  const title = (film.title ?? "").trim();
  const caption = (film.caption ?? "").trim();
  const name = title ? `Play video: ${esc(title)}` : "Play video";
  // BACKLOG-0447 AC-1: the title names the film (the button, the cover's alt, the lightbox) either
  // way; `show_title` only decides whether it prints under the frame (the default rule: video.ts).
  const printed = showsTitle(film) ? title : "";

  const figcaption =
    printed || caption
      ? `<figcaption class="tlr-video-gallery-caption">` +
        (printed ? `<span class="tlr-video-gallery-film">${esc(printed)}</span>` : "") +
        (caption ? `<span class="tlr-video-gallery-note">${esc(caption)}</span>` : "") +
        `</figcaption>`
      : "";

  return (
    `<li class="tlr-video-gallery-item">` +
    `<figure class="tlr-video-gallery-figure">` +
    `<div class="tlr-video-frame">` +
    `<button type="button" class="tlr-video-play" data-youtube-id="${esc(id)}"` +
    (title ? ` data-video-title="${esc(title)}"` : "") +
    (caption ? ` data-video-caption="${esc(caption)}"` : "") +
    ` aria-haspopup="dialog" aria-label="${name}">` +
    poster(film, galleryCover, aspect, title) +
    `<span class="tlr-video-play-glyph" aria-hidden="true">${pointerSvgMarkup("right")}</span>` +
    `</button>` +
    watchLink(film.featured_in, featured) +
    `</div>` +
    figcaption +
    `</figure>` +
    `</li>`
  );
}

/**
 * Render ONE video gallery block to a trusted, fully-escaped html string. Returns "" when no film
 * carries a playable id: an honest empty, never a rail claiming films the page doesn't have (PQ-5).
 * `ordinal` is the gallery's place among the page's galleries, so its heading's id is unique.
 * `featured` resolves a film's Featured in against the published pages (BACKLOG-0447 AC-5).
 */
export function renderVideoGallery(
  block: VideoGalleryBlock,
  ordinal = 1,
  featured: FeaturedResolver = NO_FEATURED,
): string {
  const films = (Array.isArray(block.items) ? block.items : []).filter((f) =>
    YOUTUBE_ID_RE.test((f?.youtube_id ?? "").trim()),
  );
  if (films.length === 0) return "";

  const aspect: Aspect = block.aspect === "9:16" ? "9:16" : "16:9";
  const galleryCover = (block.cover_media_id ?? "").trim();
  const title = (block.title ?? "").trim();
  // The titled gallery is a region named by its own h2 (L-5); untitled, it is no landmark at all,
  // so two untitled galleries are never two regions of one name. The list is always "Films".
  const headingId = `tlr-video-gallery-${ordinal}-title`;

  const items = films.map((f) => renderFilm(f, galleryCover, aspect, featured)).join("");
  // BACKLOG-0433: a grid is the same films in a wrapping list, sized like the image grid — no
  // rail, so no arrows and no slider wiring. Each frame is still a lightbox trigger (the click
  // router keys on `.tlr-video-gallery`, which both layouts are).
  const grid = block.layout === "grid";
  const body = grid
    ? `<ul class="tlr-video-gallery-grid" aria-label="Films">${items}</ul>`
    : sliderRail(
        `<ul class="tlr-video-gallery-track tlr-slider-track" aria-label="Films">${items}</ul>`,
        "Previous films",
        "Next films",
      );

  return (
    `<section class="tlr-video-gallery" data-aspect="${aspect}"` +
    (grid ? ` data-layout="grid"` : "") +
    (title ? ` aria-labelledby="${headingId}">` : ">") +
    (title ? `<h2 class="tlr-video-gallery-title" id="${headingId}">${esc(title)}</h2>` : "") +
    body +
    `</section>`
  );
}
