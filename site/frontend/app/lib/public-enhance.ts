// The public enhancer bootstrap — ONE list of what a public document can need on the client,
// and the two functions that apply it (docs/architecture/public-enhancer-bootstrap-contract.md,
// ADR-0093, PERF-04).
//
// This module is built TWICE, on purpose, into two graphs that never meet on one document:
//
//   • by `vite.public-enhance.config.ts` into its own entry, which `root.tsx` emits as a
//     `<script type="module">` on a BROCHURE document — one that renders no `<Scripts>` and
//     loads no React (lib/hydration.ts). `bootPublic()` is that entry.
//   • by the React Router build, imported by `page-view.tsx` and `root.tsx`, which call
//     `enhancePage` / `enhanceChrome` from effects on a HYDRATED document (a module page, a
//     page placing a primitive).
//
// One implementation, two triggers. The alternative is two lists, and the day the signup
// enhancer is in one and not the other is the day a client's form silently reverts to a
// native POST on half their pages. Nothing here may import React, the router, or the module
// registry (`app/modules/index.ts`) — `scaffold/tests/public-enhance-graph.test.js` walks this
// file's import graph from the source and fails the gate if anything does.
//
// FRAMEWORK-FREE BY CONSTRUCTION: every import below is a plain-DOM enhancer or a pure lib.

import { enhanceNav } from "./nav-enhance";
import { bootNonce } from "./page-script";
import { enhanceConsent } from "./consent-enhance";
import { enhanceTocScroll } from "./toc-scroll";
import { applyRequestedStart, loadVideoFacade, playVideoMoment } from "./video-facade-enhance";
import { destroyVideoLightbox, openVideoLightbox } from "./video-lightbox";
import { sendPageview, startPage } from "./pageview-beacon";
import { modulePageEnhancers } from "../modules/public-enhance";

type Teardown = () => void;
type Enhancer = (root: Document) => Teardown;

/**
 * The lazily-loaded page enhancers and the marker each is gated on (contract clause 2). Each
 * marker is the enhancer's OWN root selector — the same query it runs first — so the gate and
 * the enhancer cannot disagree about what a hit is, and both triggers read one source: the
 * document. (`page-view.tsx` used to gate on a substring of the html; a substring is not a
 * selector, and "tlr-gallery" matched `.tlr-gallery-caption` on a page with no gallery.)
 */
const PAGE_ENHANCERS: ReadonlyArray<{
  marker: string;
  load: () => Promise<Enhancer>;
}> = [
  { marker: ".tlr-gallery", load: () => import("./gallery-enhance").then((m) => m.enhanceGalleries) },
  { marker: "[data-tlr-signup] form.tlr-signup-form", load: () => import("./signup-enhance").then((m) => m.enhanceSignups) },
  { marker: "form[data-tlr-review-form]", load: () => import("./review-form-enhance").then((m) => m.enhanceReviewForms) },
  { marker: "details[data-tlr-disclosure]", load: () => import("./disclosure-enhance").then((m) => m.enhanceDisclosures) },
  { marker: ".tlr-cite-ref", load: () => import("./citation-tether").then((m) => m.enhanceCitationTether) },
  { marker: ".tlr-slider", load: () => import("./slider-enhance").then((m) => m.enhanceSliders) },
  { marker: ".tlr-logo-marquee", load: () => import("./logo-marquee-enhance").then((m) => m.enhanceLogoMarquees) },
  { marker: ".tlr-feed-video-play", load: () => import("./feed-video-enhance").then((m) => m.enhanceFeedVideos) },
  // HERO-01/02/03 — the settle. Found missing by the e2e suite on the first instance, not by
  // the inventory: it was a React hook in HeroShell, so a brochure hero page painted its
  // site header over the hero and never settled. Lazy like the rest; a page with no hero
  // never loads it.
  { marker: ".tlr-hero", load: () => import("./hero-settle").then((m) => m.enhanceHeroes) },
  // BACKLOG-0594: the photo hero's reveal after a client navigation (a full load runs the inline
  // copy at parse time, which has already moved the root off "" and makes this a no-op).
  { marker: '.tlr-hero[data-hero-photo=""]', load: () => import("./hero-photo").then((m) => m.enhanceHeroPhoto) },
  // BACKLOG-0565 (X9): the lockup's sub-line fit, which ran only as a React effect and so never
  // on a public page. The header's lockup is chrome, but it re-renders with each page, so it is
  // fitted with the page.
  { marker: ".tlr-lockup", load: () => import("./lockup-enhance").then((m) => m.enhanceLockups) },
  // BACKLOG-0546: the gradient scrim's oval centred on the hero's wordmark, measured.
  { marker: ".tlr-hero .tlr-hero__name", load: () => import("./hero-scrim-anchor").then((m) => m.enhanceHeroScrimAnchor) },
  // ALT-03 mount points — authored side panels, as native <dialog>s in plain DOM (BACKLOG-0214,
  // John 2026-10-02: no React). Until 1.0.1 these were the one enhancer that mounted React, and
  // a page carrying one hydrated the whole framework for it.
  { marker: "[data-tlr-primitive]", load: () => import("./side-panel-enhance").then((m) => m.enhanceSidePanels) },
];

// Clause 3 — one `current` handle per function. A second call is apply-over-clean.
let currentPage: Teardown | null = null;
let currentChrome: Teardown | null = null;

/** Clause 8 — one enhancer's failure is its own. Logged with its name; the rest still bind. */
function guarded(name: string, fn: () => Teardown | void): Teardown {
  try {
    const off = fn();
    return typeof off === "function" ? off : () => {};
  } catch (err) {
    console.error(`[public-enhance] ${name} failed to apply`, err);
    return () => {};
  }
}

/**
 * Enhance the authored body of the page in `root`: galleries, signup, disclosures, citation
 * tethers, sliders, logo marquees, feed video, TOC scroll, the video facade, and every
 * installed module's `pageEnhance`. Returns the teardown that releases all of it.
 *
 * Idempotent (clause 3): calling it again first tears the previous application down.
 */
export function enhancePage(root: Document): Teardown {
  currentPage?.();
  let cancelled = false;
  const offs: Teardown[] = [];

  // Clause 6.1 — the video facade FIRST and SYNCHRONOUSLY: one delegated click listener,
  // bound before any await. `autoplay=1` only starts inside the click gesture, and a lazily
  // attached listener races the click — both were intermittent bugs before this shape.
  // A frame inside a video gallery (BACKLOG-0393) opens its film in the house lightbox instead of
  // playing in place — the same gesture, the same iframe builder, routed by where the button is.
  if (root.querySelector(".tlr-video, .tlr-video-gallery")) {
    offs.push(
      guarded("video-facade", () => {
        // BACKLOG-0498: the page's own `?t=` moves the start of the film it names (loads nothing).
        applyRequestedStart(root, root.location.search);
        const onClick = (e: MouseEvent) => {
          // A key moment plays its film from that second in place; a plain link only if it can't.
          const moment = (e.target as Element | null)?.closest?.(".tlr-video-moment[data-start]");
          if (moment instanceof HTMLElement) {
            // A modified press (a new tab, a new window) is the link's, as on any link.
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            if (playVideoMoment(moment)) e.preventDefault();
            return;
          }
          const btn = (e.target as Element | null)?.closest?.(".tlr-video-play[data-youtube-id]");
          if (!(btn instanceof HTMLElement)) return;
          if (btn.closest(".tlr-video-gallery")) openVideoLightbox(btn);
          else loadVideoFacade(btn);
        };
        root.addEventListener("click", onClick);
        return () => {
          root.removeEventListener("click", onClick);
          destroyVideoLightbox();
        };
      }),
    );
  }
  // Clause 6.2 — TOC smooth scroll, synchronous, no chunk.
  if (root.querySelector(".tlr-toc-list")) {
    offs.push(guarded("toc-scroll", enhanceTocScroll));
  }
  // Clause 6.3 — the lazily-loaded page enhancers, in parallel, each binding when its chunk
  // resolves. A chunk that fails to load rejects its own promise and nothing else.
  for (const { marker, load } of PAGE_ENHANCERS) {
    if (!root.querySelector(marker)) continue;
    void load().then(
      (enhance) => {
        if (cancelled) return;
        offs.push(guarded(marker, () => enhance(root)));
      },
      (err) => console.error(`[public-enhance] ${marker} chunk failed to load`, err),
    );
  }
  // Clause 6.4 — module `pageEnhance` hooks, after core's, in registry order. The hook is the
  // marker gate (it inspects the DOM and imports on a hit), and may return a teardown, a
  // promise of one, or nothing.
  for (const { key, pageEnhance } of modulePageEnhancers) {
    try {
      const result = pageEnhance(root);
      if (result && typeof result === "object" && "then" in result) {
        void result.then(
          (off) => {
            if (cancelled) off?.();
            else if (off) offs.push(off);
          },
          (err) => console.error(`[public-enhance] module ${key} failed to apply`, err),
        );
      } else if (typeof result === "function") {
        offs.push(result);
      }
    } catch (err) {
      console.error(`[public-enhance] module ${key} failed to apply`, err);
    }
  }

  const teardown = () => {
    cancelled = true;
    for (const off of offs.splice(0)) off();
    if (currentPage === teardown) currentPage = null;
  };
  currentPage = teardown;
  return teardown;
}

/**
 * Enhance the site chrome in `root`: the mobile nav drawer, the cookie-consent bar and its
 * footer reopen control, and Google Analytics on grant (its measurement id is on
 * `<body data-tlr-ga>`; the nonce for the injected gtag script comes from the page's own
 * bootstrap script element, never from a data attribute). Once per document (clause 4).
 */
export function enhanceChrome(root: Document): Teardown {
  currentChrome?.();
  const offs: Teardown[] = [
    guarded("nav", () => enhanceNav(root)),
    guarded("consent", () => enhanceConsent(root, { nonce: bootNonce(root) })),
  ];
  const teardown = () => {
    for (const off of offs.splice(0)) off();
    if (currentChrome === teardown) currentChrome = null;
  };
  currentChrome = teardown;
  return teardown;
}


/**
 * The script entry for a brochure document (contract §"Entry"). Runs once, after the parser
 * (a module script is deferred), and releases everything on `pagehide` (clause 5).
 */
export function bootPublic(root: Document = document): void {
  // NOT here: the cross-document view-transition direction stamp (MOTION-01 under ADR-0093
  // option A). `pagereveal` fires at the first rendering opportunity, before this deferred
  // module has run — so that stamp is an inline script in <head> (`NAV_DIRECTION_INLINE`).
  const offChrome = enhanceChrome(root);
  const offPage = enhancePage(root);
  // Clause 6.6 — the pageview beacon last, fire-and-forget. Once per document: a brochure
  // document has no client navigation to re-fire on.
  void sendPageview(root.location.pathname);
  // BACKLOG-0283b: count this document's visible seconds; `pagehide` sends its page_leave.
  startPage(root.location.pathname);
  root.defaultView?.addEventListener(
    "pagehide",
    () => {
      offPage();
      offChrome();
    },
    { once: true },
  );
}
