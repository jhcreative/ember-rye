// Video render (BLOCKS-12). Emits the click-to-load privacy FACADE for a VideoBlock:
// a YouTube poster + a real branded play <button> and an optional centered title/caption.
// It emits NO <iframe> and NO YouTube script — nothing
// third-party loads until the visitor presses play (the facade enhancer swaps the button
// for a youtube-nocookie iframe on click). This is AC-4 (no third-party load at rest) baked
// into the SSR output itself: the initial DOM cannot contact YouTube.
//
// SECURITY — the id was shape-bounded to ^[A-Za-z0-9_-]{11}$ at the edge (VideoBlock), so it
// carries no URL-breaking characters; we STILL esc() it on emit (defense-in-depth, the same
// posture as every other renderer here) before it lands in the poster src + data attribute.
// title/caption are escaped DOM text — never markup (there is no html-kind field). The play
// glyph is the SHARED Pointer mark (right = play = "forward", the app's one wayfinding
// vocabulary), so the facade speaks the same language as the rest of the UI.

import { NO_FEATURED, watchLink, type FeaturedResolver } from "./featured-page";
import { escapeHtml as esc } from "./html-escape";
import { pointerSvgMarkup } from "./pointer-svg";
import { responsiveSrc, VIDEO_COVER_WIDTHS } from "./media-url";
import { MQ_MOBILE } from "./breakpoints";
import { showsTitle } from "./section/video";
import { asSeconds, formatClock, momentQuery, publishedMoments, type VideoMomentView } from "./video-timeline";

type VideoBlockView = {
  youtube_id?: string | null;
  title?: string | null;
  caption?: string | null;
  cover_media_id?: string | null;
  show_title?: boolean | null;
  featured_in?: string | null;
  start?: number | null;
  moments?: readonly VideoMomentView[] | null;
};

/** A Video BLOCK, as the blocks body places it (BACKLOG-0498); a feed card's film passes none. */
export type VideoBlockPlacement = { first: boolean };

// BACKLOG-0498 — the key moments, under the player: a row of plain links, so each is reachable by
// Tab, announced as a link to a place in the film, and still works with JavaScript off (it reloads
// this page at `?t=`, the Clip's url). The enhancer turns a press into the player starting there.
// It is in the server's markup, so the row's space is the page's from the first paint (PQ-33): the
// enhancer adds and removes nothing in it. The nav is named for the film it moves through.
function momentsRow(id: string, title: string, block: VideoBlockView, first: boolean): string {
  const moments = publishedMoments(block.moments);
  if (moments.length === 0) return "";
  const links = moments
    .map(
      (m) =>
        `<li><a class="tlr-video-moment" href="${esc(momentQuery(m.seconds, id, first))}" data-start="${m.seconds}">` +
        `<span class="tlr-video-moment-time">${formatClock(m.seconds)}</span> ` +
        `<span class="tlr-video-moment-label">${esc(m.label)}</span></a></li>`,
    )
    .join("");
  const name = title ? `Key moments: ${esc(title)}` : "Key moments";
  return `<nav class="tlr-video-moments" aria-label="${name}"><ol class="tlr-video-moments-list">${links}</ol></nav>`;
}

// The standing privacy note under the video is GONE (John, 2026-07-27). It sat directly below
// the caption, in the same centred position, with no label and nothing in the editor that
// produced it — so on the page it read as a second caption the client could not edit or remove.
// The BEHAVIOUR it described is unchanged and is the actual guarantee: no iframe, no YouTube
// script, no third-party byte until the visitor presses play.
//
// YouTube's universally-present poster (480×360). One rendition in v1 — hqdefault always
// exists (unlike maxresdefault, which 404s on some videos), so no fallback dance (Jony).
function posterSrc(id: string): string {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

// The author's cover (BACKLOG-0367), when set, replaces that thumbnail: 480px stretched over
// the frame was the blurry first impression John saw on a crisp film. `sizes` states the real
// box — the column below the mobile breakpoint, the 720px measure above it (BACKLOG-0366) —
// so a 2x laptop picks 1600, not the 900 a flat hint would under-fetch. 720 IS `$tlr-measure`
// (taste.$measure, the house default): a site whose taste file changes the measure keeps a hint
// that is close but not exact, which only ever moves the choice by one rung (cold review, N3). A cover is OUR media:
// `responsiveSrc` builds the same-origin path, and `esc()` still guards the attribute.
const COVER_SIZES = `${MQ_MOBILE} 100vw, 720px`;

function coverImgAttrs(mediaId: string): string {
  const srcset = VIDEO_COVER_WIDTHS.map(
    (w) => `${responsiveSrc(mediaId, w)} ${w}w`,
  ).join(", ");
  return (
    `src="${esc(responsiveSrc(mediaId, 900))}" ` +
    `srcset="${esc(srcset)}" sizes="${COVER_SIZES}" width="1600" height="900"`
  );
}

export function renderVideo(
  block: VideoBlockView,
  featured: FeaturedResolver = NO_FEATURED,
  placement?: VideoBlockPlacement,
): string {
  const id = (block.youtube_id ?? "").trim();
  // Honest-empty (PQ-5): a video with no id renders nothing. The editor prunes an incomplete
  // video at save (dropIncompleteOuterBlocks); this is the render-side backstop, and it also
  // means a client that somehow slipped an empty id past emits no broken chrome.
  if (id === "") return "";

  const title = (block.title ?? "").trim();
  const caption = (block.caption ?? "").trim();
  const safeId = esc(id);
  const cover = (block.cover_media_id ?? "").trim();
  // BACKLOG-0498: the block's own start, where a press plays from when no moment or `?t=` says
  // otherwise. Digits only (the edge bounds it; asSeconds re-checks), and 0 is the film's start.
  const start = asSeconds(block.start);

  // The play button carries the accessible name (a real labeled control — AC-9); the poster
  // alt derives from the title (AC-7) and is decorative-empty when there is no title, so the
  // name is announced once, by the button.
  const playLabel = title ? `Play video: ${esc(title)}` : "Play video";
  const posterAlt = title ? esc(title) : "";

  // A real h2, as the image block's title is (gallery-render.ts): the page's heading outline and
  // an answer engine both read a titled film as a section (Jony, 2026-10-05: one media vocabulary).
  // BACKLOG-0447 AC-1: `show_title: false` drops the printed h2 and nothing else; the title still
  // names the video above (the default rule: lib/section/video.ts).
  const titleHtml = showsTitle(block) ? `<h2 class="tlr-video-title">${esc(title)}</h2>` : "";
  const captionHtml = caption
    ? `<figcaption class="tlr-video-caption">${esc(caption)}</figcaption>`
    : "";

  return (
    // `data-tlr-video-block` marks a Video BLOCK (not a feed card's film): the page's `?t=` names
    // the first one (BACKLOG-0498, video-timeline.ts).
    `<figure class="tlr-video"${placement ? " data-tlr-video-block" : ""}>` +
    titleHtml +
    `<div class="tlr-video-frame">` +
    `<button type="button" class="tlr-video-play" data-youtube-id="${safeId}"` +
    (title ? ` data-video-title="${esc(title)}"` : "") +
    (start ? ` data-start="${start}"` : "") +
    ` aria-label="${playLabel}">` +
    `<img class="tlr-video-poster" ` +
    (cover
      ? coverImgAttrs(cover)
      : `src="${esc(posterSrc(id))}" width="480" height="360"`) +
    ` alt="${posterAlt}" loading="lazy" decoding="async" />` +
    `<span class="tlr-video-play-glyph" aria-hidden="true">${pointerSvgMarkup("right")}</span>` +
    `</button>` +
    watchLink(block.featured_in, featured) + // BACKLOG-0447 AC-5, as a gallery film's
    `</div>` +
    (placement ? momentsRow(id, title, block, placement.first) : "") +
    captionHtml +
    `</figure>`
  );
}
