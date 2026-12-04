// BACKLOG-0594 — the photo hero's first impression, chosen by us rather than by each engine.
//
// THE ARRIVAL, IN ORDER.
//   1. First frame: the title and identity (as before) over a 32 px blurred preview of the photo,
//      stretched full bleed over its mean tone, both inlined by the server (PageRead.hero_preview).
//      Never flat ink.
//   2. The rendition loads (preloaded from the HTML, one URL per media rung) into the hero's photo
//      layer, which sits at opacity 0 while script is on, so no engine shows it half painted.
//   3. Once it is DECODED, the root flips to `data-hero-photo="in"` and the layer fades in once
//      (hero-shell.scss; none under reduced motion). A photo already decoded before the first
//      frame was painted needs no arrival: it shows at once ("now").
//   With JavaScript off, `html[data-tlr-js]` is absent, the layer is never hidden, and the photo
//   paints when it loads, over the preview instead of over ink.
//
// MEDIA RUNGS, NOT image-set() (RTS-1 amendment, Nathan). `image-set()` picks by resolution alone
// and cannot see the viewport's width, and a preload's `imagesrcset` is chosen by a different,
// engine-specific heuristic; nothing guarantees the two pick the same file, and a mismatch is a
// second download of the largest resource on the page. So each rung is a media query, written
// once here, used verbatim by the preload's `media` and by the CSS rule: exactly one rung matches
// a screen, and the preload and the CSS name the same URL by construction.
//
// THE DENSITY CAP (Jony). Under a 70% scrim the photo is light and colour, not detail: desktop
// rungs are chosen for width x min(DPR, 1.5), the phone's for width x min(DPR, 2). A 1280 px
// laptop at 2x gets 1920, a 2560 px retina display 2560, an iPhone 900 (as it did before).
//
// THE REVEAL READS WHAT THE CSS CHOSE. Script never re-derives the rung: it asks the photo layer
// for its computed `background-image` and decodes that URL, which is the preloaded one. One rule
// for the choice, in CSS; script only waits for it.

import type { components } from "./api/types.gen";

export type HeroPhotoPreview = components["schemas"]["HeroPreview"];
type HeroPreview = HeroPhotoPreview;

/** Below this width the phone's 4:5 crop is drawn (hero-shell.scss `$tlr-compose-phone`). */
const PHONE_MAX = 600;
const LO = "(resolution < 1.5dppx)";
const HI = "(resolution >= 1.5dppx)";

/** The ladder: [width, media]. Widths match core/hero_ladder.py; each media list is exclusive. */
export const DESKTOP_RUNGS: ReadonlyArray<readonly [number, string]> = [
  [1280, `(${PHONE_MAX}px < width <= 1280px) and ${LO}, (${PHONE_MAX}px < width <= 853px) and ${HI}`],
  [1920, `(1280px < width <= 1920px) and ${LO}, (853px < width <= 1280px) and ${HI}`],
  [2560, `(width > 1920px), (width > 1280px) and ${HI}`],
];
export const PHONE_RUNGS: ReadonlyArray<readonly [number, string]> = [
  [640, `(width <= ${PHONE_MAX}px) and ${LO}, (width <= 320px) and ${HI}`],
  [900, `(320px < width <= 450px) and ${HI}`],
  [1280, `(450px < width <= ${PHONE_MAX}px) and ${HI}`],
];
/** What an engine without range media queries is given: the CSS's unconditioned base rules. */
const DESKTOP_FALLBACK = 1920;
const PHONE_FALLBACK = 900;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const URI_RE = /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/;
const TONE_RE = /^#[0-9a-f]{6}$/i;

export type HeroPhoto = {
  /** One preload per rung: the same URL the CSS rule under the same media names. */
  preloads: Array<{ href: string; media: string }>;
  /** The rung rules, for an inline <style>. */
  css: string;
  /** The preview and tone custom properties, for the hero root's style. */
  vars: Record<string, string>;
};

const desktopUrl = (id: string, w: number) => `/api/media/${id}?w=${w}&use=hero`;
const phoneUrl = (id: string, w: number, fx: number | null, fy: number | null) =>
  `/api/media/${id}?w=${w}&ar=4x5&use=hero` +
  (fx != null ? `&fx=${fx}` : "") +
  (fy != null ? `&fy=${fy}` : "");

const LAYER = ".tlr-hero[data-hero-photo] .tlr-hero__image::before";

/**
 * The photo hero's view, or null when there is no valid preview: the page then renders exactly
 * as before this ticket (the server only sends a preview once every rung is rendered). The id and
 * the preview strings are re-checked here before they reach a CSS url() (defence in depth; the
 * server validated them too).
 */
export function heroPhotoView(
  mediaId: string | null | undefined,
  fx: number | null | undefined,
  fy: number | null | undefined,
  preview: HeroPreview | null | undefined,
): HeroPhoto | null {
  if (!mediaId || !UUID_RE.test(mediaId) || !preview) return null;
  const { desktop, phone } = preview;
  if (![desktop, phone].every((p) => p && URI_RE.test(p.uri) && TONE_RE.test(p.tone))) return null;
  const x = fx ?? null;
  const y = fy ?? null;
  const rule = (url: string) => `${LAYER}{background-image:url("${url}")}`;
  const preloads = [
    ...DESKTOP_RUNGS.map(([w, media]) => ({ href: desktopUrl(mediaId, w), media })),
    ...PHONE_RUNGS.map(([w, media]) => ({ href: phoneUrl(mediaId, w, x, y), media })),
  ];
  const css =
    rule(desktopUrl(mediaId, DESKTOP_FALLBACK)) +
    `@media (max-width:${PHONE_MAX}px){${rule(phoneUrl(mediaId, PHONE_FALLBACK, x, y))}}` +
    preloads.map((p) => `@media ${p.media}{${rule(p.href)}}`).join("");
  return {
    preloads,
    css,
    vars: {
      "--hero-preview": `url("${desktop.uri}")`,
      "--hero-tone": desktop.tone,
      "--hero-preview-mobile": `url("${phone.uri}")`,
      "--hero-tone-mobile": phone.tone,
    },
  };
}

/**
 * The reveal, as one plain-DOM function. `HERO_PHOTO_REVEAL_INLINE` below is this function's
 * body for the parser-time inline script (the earliest moment it can run, right after the hero's
 * markup); `enhanceHeroPhoto` runs it after a client-side navigation, where React never executes
 * an inserted script. hero-photo.test.ts runs both against the same cases.
 */
export function revealHeroPhoto(doc: Document): void {
  const hero = doc.querySelector('.tlr-hero[data-hero-photo=""]');
  const layer = hero?.querySelector(".tlr-hero__image");
  if (!hero || !layer) return;
  const view = doc.defaultView;
  hero.setAttribute("data-hero-photo", "wait");
  let painted = false;
  view?.requestAnimationFrame?.(() => view.requestAnimationFrame(() => (painted = true)));
  const show = () => hero.setAttribute("data-hero-photo", painted ? "in" : "now");
  const found = /url\(["']?(.*?)["']?\)/.exec(view?.getComputedStyle(layer, "::before").backgroundImage ?? "");
  if (!found || !view) return show();
  const img = new view.Image();
  img.src = found[1];
  if (img.decode) img.decode().then(show, show);
  else if (img.complete) show();
  else img.onload = img.onerror = show;
}

/** The same steps, hand-written ES5 for an inline <script> (no bundler reaches it). */
export const HERO_PHOTO_REVEAL_INLINE =
  "(function(d){var h=d.querySelector('.tlr-hero[data-hero-photo=\"\"]'),l=h&&h.querySelector('.tlr-hero__image'),w=d.defaultView;" +
  "if(!h||!l)return;h.setAttribute('data-hero-photo','wait');var p=false;" +
  "if(w&&w.requestAnimationFrame)w.requestAnimationFrame(function(){w.requestAnimationFrame(function(){p=true})});" +
  "function s(){h.setAttribute('data-hero-photo',p?'in':'now')}" +
  "var m=/url\\([\"']?(.*?)[\"']?\\)/.exec((w&&w.getComputedStyle(l,'::before').backgroundImage)||'');" +
  "if(!m||!w)return s();var i=new w.Image();i.src=m[1];" +
  "if(i.decode)i.decode().then(s,s);else if(i.complete)s();else i.onload=i.onerror=s})(document);";

/** The page enhancer (public-enhance PAGE_ENHANCERS): a hero rendered after a client navigation. */
export function enhanceHeroPhoto(root: Document): () => void {
  revealHeroPhoto(root);
  return () => {};
}
