// Client-side video facade loader (BLOCKS-12). Progressive enhancement over the server-
// rendered facade (video-render.ts): the poster + play <button> are fully in the SSR DOM and
// contact NOTHING third-party at rest (AC-4). A CLICK swaps the button for the real player —
// and ONLY then does a request reach YouTube (AC-5).
//
// WHY THIS IS A PLAIN SYNCHRONOUS FUNCTION (not a lazy enhancer): autoplay=1 only starts the
// video if the iframe is created SYNCHRONOUSLY inside the user's click gesture. The click
// listener is therefore attached eagerly + delegated by PageView (static import, no dynamic
// import()) — a lazily-attached listener races the click ("click does nothing" intermittently),
// and creating the iframe after an async import misses the gesture (video loads but never plays).
// The module is tiny (DOM only), so bundling it always costs effectively nothing (BP-3).
//
// SECURITY (BP-6 — Orly signs this):
//   • The iframe loads from www.youtube-nocookie.com ONLY — the single origin pinned in the CSP
//     frame-src (server.js + csp.ts). A youtube.com (cookie-setting) embed would be BLOCKED by
//     that policy; the nocookie host defers all cookies until playback.
//   • We re-validate the id shape (^[A-Za-z0-9_-]{11}$) before building the src — never inject
//     an unchecked value into a URL.
//   • origin=<our origin> is REQUIRED or YouTube returns Error 153 (player configuration error)
//     and the video never plays. We deliberately do NOT pass enablejsapi: with the JS API on,
//     YouTube ignores the autoplay URL param (playback must then be API-driven, which the
//     autoplay policy blocks without a fresh gesture) — that regressed "click = play".
//   • sandbox: allow-scripts + allow-same-origin (YouTube's OWN cross-origin, can't reach our
//     DOM/storage) + allow-presentation (fullscreen) + allow-popups + allow-popups-to-escape-
//     sandbox (so YouTube's own "Watch on YouTube" link — shown when a video's owner disabled
//     embedding — opens a real new tab; the surfaced error keeps a working escape). allow="…"
//     grants only autoplay, encrypted-media (DRM), picture-in-picture, fullscreen.

import { asSeconds, formatClock, requestedStart } from "./video-timeline";

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const NOCOOKIE_ORIGIN = "https://www.youtube-nocookie.com";

/**
 * The player's address: the nocookie embed, autoplay, and `start=<s>` when the film starts past its
 * first second (BACKLOG-0498: a key moment, the page's `?t=`, or the block's own start). Null for an
 * id that fails the shape gate. Pure, so the unit suite pins the exact src the browser loads.
 */
export function youtubeEmbedSrc(id: string, origin: string, start?: number | null): string | null {
  if (!YOUTUBE_ID_RE.test(id)) return null;
  const at = asSeconds(start);
  return (
    `${NOCOOKIE_ORIGIN}/embed/${id}?autoplay=1` +
    (at ? `&start=${at}` : "") +
    `&origin=${encodeURIComponent(origin)}`
  );
}

/**
 * The player iframe, built ONE way for every surface that plays a film: the single player's swap
 * below and the gallery's lightbox (video-lightbox.ts, BACKLOG-0393). Returns null for an id that
 * fails the shape gate — never embed an unbounded id. Must be called synchronously from the click
 * (see the gesture note above).
 */
export function buildYoutubeIframe(id: string, title: string, start?: number | null): HTMLIFrameElement | null {
  const src = youtubeEmbedSrc(id, location.origin, start); // shape gate: never embed an unbounded id.
  if (!src) return null;
  const iframe = document.createElement("iframe");
  iframe.className = "tlr-video-iframe";
  iframe.src = src;
  // The frame names the FILM, not the act of pressing play: "Play video: X" was the button's
  // name and stopped being true the moment the player replaced it (Jony, 2026-10-05).
  iframe.title = title || "Video";
  iframe.loading = "lazy";
  iframe.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
  iframe.setAttribute("allowfullscreen", "");
  iframe.setAttribute(
    "sandbox",
    "allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox",
  );
  return iframe;
}

// Swap one facade button for its player, IN PLACE. Must be called synchronously from the click
// handler (see the gesture note above). Idempotent-safe: an invalid id or missing frame no-ops.
// `start` (BACKLOG-0498) is a key moment's second; without one the button's own `data-start` (the
// page's `?t=`, else the block's start) is where it plays from.
export function loadVideoFacade(btn: HTMLElement, start?: number | null): void {
  const id = btn.dataset.youtubeId ?? "";
  const title = btn.dataset.videoTitle ?? "";
  const iframe = buildYoutubeIframe(id, title, start ?? Number(btn.dataset.start ?? 0));
  if (!iframe) return;
  const frame = btn.parentElement; // .tlr-video-frame
  if (!frame) return;
  // The film's id and name ride the player, so a key moment pressed while it plays can rebuild it.
  iframe.dataset.youtubeId = id;
  iframe.dataset.videoTitle = title;

  // Replace the button with the player in place; move focus into it so a keyboard user who
  // pressed the button lands on the now-focusable player (AC-5 / AC-9).
  frame.replaceChildren(iframe);
  iframe.focus?.();
}

/**
 * A key moment pressed (BACKLOG-0498): its film plays from that second, in the same frame, inside
 * the same gesture. Before play it is the facade's swap; while the film plays, the player is
 * rebuilt at the new second (one player, never two). Returns false when the link has no film to
 * drive, so the caller lets the plain `?t=` link navigate (the honest fallback).
 */
export function playVideoMoment(link: HTMLElement): boolean {
  const at = asSeconds(Number(link.dataset.start));
  const frame = link.closest(".tlr-video")?.querySelector<HTMLElement>(".tlr-video-frame");
  if (at === null || !frame) return false;
  const btn = frame.querySelector<HTMLElement>(".tlr-video-play[data-youtube-id]");
  if (btn) {
    loadVideoFacade(btn, at);
    return frame.querySelector(".tlr-video-iframe") !== null;
  }
  const playing = frame.querySelector<HTMLIFrameElement>(".tlr-video-iframe");
  const id = playing?.dataset.youtubeId ?? "";
  const iframe = buildYoutubeIframe(id, playing?.dataset.videoTitle ?? "", at);
  if (!playing || !iframe) return false;
  iframe.dataset.youtubeId = id;
  iframe.dataset.videoTitle = playing.dataset.videoTitle ?? "";
  frame.replaceChildren(iframe);
  iframe.focus?.();
  return true;
}

/**
 * The page's own `?t=` (BACKLOG-0498, the Clip's url): the film it names plays from there on the
 * press. It loads nothing (ADR-0035: no YouTube byte before the visitor asks); it moves the play
 * button's start and says so in its name. `?t=` names the page's first Video block, `v=` another.
 */
export function applyRequestedStart(root: Document, search: string): void {
  const blocks = root.querySelectorAll<HTMLElement>("figure[data-tlr-video-block]");
  blocks.forEach((figure, i) => {
    const btn = figure.querySelector<HTMLElement>(".tlr-video-play[data-youtube-id]");
    if (!btn) return;
    const at = requestedStart(search, btn.dataset.youtubeId ?? "", i === 0);
    if (at === null || btn.dataset.tlrAt) return; // once: a second enhance never says it twice
    btn.dataset.tlrAt = String(at);
    btn.dataset.start = String(at);
    const name = btn.getAttribute("aria-label") ?? "Play video";
    btn.setAttribute("aria-label", `${name}, from ${formatClock(at)}`);
  });
}
