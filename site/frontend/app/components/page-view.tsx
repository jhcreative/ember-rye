// Renders an admin-authored page: scoped <style>, the trusted HTML body, and
// the IIFE-wrapped <script> carrying the per-response CSP nonce. The wrapper's
// data-page attribute is the scope anchor that scopeCss()/buildIife() target.
//
// HTML/CSS/JS are admin-trusted content (not visitor input), rendered raw — the
// same trust model as the SvelteKit variant's {@html} (ADR-0005, threat model
// T-T1: the CSP nonce, not sanitization, is the XSS control here).
//
// PILLAR RENDER (UPM-03 AC-UPM03.02): when a top-level page has children, the
// system child list is spliced into the authored html SERVER-SIDE (see
// render-page.server.ts → composePillarHtml) before it reaches this component.
// So `html` here is the final, single, trusted body block whether the page is a
// pillar, a leaf, or a child — this component stays render-mechanism-only and
// did not change shape for UPM-03. The injected list lives inside the
// [data-page="{slug}"] wrapper, so scoped scss styles it (AC-UPM03.08).
//
// The page's <script> runs with the document on a full load and, after a client-side
// navigation (which never runs a React-inserted script), once from usePageScript: see
// lib/page-script.ts.
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";

import { HeroPhotoHead, HeroPhotoReveal } from "./hero/HeroPhoto";
import { ImageHero } from "./hero/ImageHero";
import { TextBanner } from "./hero/TextBanner";
import { TextHero } from "./hero/TextHero";
import type { HeroTextView } from "../lib/hero-text";
import { guardInlineScript, guardInlineStyle } from "../lib/inline-guard";
import { heroRenders } from "../lib/hero-mode";
import { heroPhotoView, type HeroPhoto } from "../lib/hero-photo";
import { enhancePage } from "../lib/public-enhance";
import { PosterPreconnect } from "../lib/poster-preconnect";
import { moduleRegistry } from "../modules/index";
import { COMPOSE_PHONE } from "../lib/breakpoints";
import { PAGE_HEAD_SLOT, placePageHead } from "../lib/page-head-slot";
import {
  isScriptBarredPath,
  markPageScript,
  noteAuthoredCodeRan,
  pageScriptAction,
  pageScriptKey,
  runPageScript,
} from "../lib/page-script";

// MOTION-01, completed 2026-07-27 — the directional page transition for links INSIDE the
// rendered page.
//
// Everything else the transition needs was already here: nav-direction.ts resolves
// forward/back, root.tsx stamps html[data-nav-direction], and app.scss drives the
// ::view-transition-* slide off it. What was missing is that React Router only opens a
// transition for ITS OWN navigations — the `viewTransition` prop, which only the SiteNav
// links carry. Every link in the page body is a plain `<a href>` in server-rendered HTML,
// so a click was a full document load: no client navigation, no transition, and the pillar →
// child move (the one that most wants the motion) never animated at all.
//
// A DELEGATED listener on the stable wrapper, not on the links: the body is rendered through
// dangerouslySetInnerHTML and React re-syncs that container, replacing the nodes and any
// listener bound to them (the D-15 defect). The wrapper survives, so this does too.
//
// It hands off to the browser for anything that is not a plain in-app navigation — modified
// clicks, new-tab targets, downloads, off-site, in-page anchors, and /api/ URLs (media, feeds)
// which are not routes at all. Cheaper to enumerate what we take than to guess what we break.
function useInternalLinkTransitions(
  ref: React.RefObject<HTMLDivElement | null>,
) {
  const navigate = useNavigate();
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // new tab / window / save
      const anchor = (e.target as Element | null)?.closest?.("a");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.hasAttribute("download")) return;
      if (anchor.target && anchor.target !== "_self") return;
      if ((anchor.getAttribute("rel") ?? "").includes("external")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return; // off-site
      if (url.pathname.startsWith("/api/")) return; // media/feeds — not a route
      // An in-page anchor (TOC, citations) must keep its native jump + the browser's own
      // scroll handling; routing it would re-render the page to reach the same place.
      if (url.pathname === window.location.pathname && url.hash) return;
      e.preventDefault();
      navigate(url.pathname + url.search + url.hash, { viewTransition: true });
    };
    host.addEventListener("click", onClick);
    return () => host.removeEventListener("click", onClick);
  }, [navigate, ref]);
}

// THE ENHANCER TRIGGER FOR A HYDRATED DOCUMENT (ADR-0093 / PERF-04 — contract clause 4).
//
// A public document that hydrates — a module page, a page placing a primitive — reaches this
// effect; a brochure document never does, because it renders no <Scripts> and the public
// bootstrap script calls the same `enhancePage` instead (lib/public-enhance.ts). ONE list of
// enhancers, ONE gate per enhancer, two triggers. Fifteen per-enhancer hooks used to live
// here; the list moved out so the script path and this path cannot drift.
//
// WHAT THIS PATH STILL HAS TO DO THAT THE SCRIPT DOES NOT — the hydration repair:
//
// Each enhancer binds listeners to, and injects controls into, nodes inside the
// `dangerouslySetInnerHTML` container. React RE-SYNCS that container on hydration: the nodes
// are replaced while the wrapper survives — the D-15 defect the link handler above dodges by
// delegating. An enhancer that bound BEFORE a swap is left holding detached nodes, and this
// effect does not re-run to repair that, because its deps (slug, html) never changed: the
// HTML *string* is identical, only the *nodes* are new. That is exactly how the Signup block
// reverted to a native form POST on every cold load.
//
// So the container is watched and `enhancePage` RE-APPLIED when the children are swapped
// (it tears its previous application down first — clause 3). Two deliberate choices:
//
//   1. The repair is IMPERATIVE, never React state. A generation counter in state was tried
//      first and is unusable: the bump re-renders, the re-render re-sets the innerHTML, and
//      that bumps again — measured at 735 swaps in 2.5 seconds on the home page.
//   2. Re-application, not just delegation. Delegation alone fixes listeners, but the gallery
//      INJECTS its controls and the slider sets its initial arrow state at setup time; only
//      running setup again restores those.
//
// `subtree` is false, so an enhancer's own mutations never retrigger it — they all happen
// deeper than these direct children.
function usePageEnhancers(
  slug: string,
  html: string,
  hostRef: React.RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    let off = enhancePage(document);
    const container = hostRef.current;
    const observer = new MutationObserver(() => {
      off = enhancePage(document);
    });
    if (container) observer.observe(container, { childList: true });
    return () => {
      observer.disconnect();
      off();
    };
  }, [slug, html, hostRef]);
}

/**
 * The authored BODY of a page: its scoped `<style>`, its trusted HTML, its JSON-LD, its
 * IIFE `<script>`, and every client enhancer that upgrades that markup.
 *
 * EXTRACTED from PageView (MOD-09) so a MODULE PILLAR can render its authored copy above the
 * module's own surface with the same behaviour as any other page. Before this, a module page
 * returned an empty body and the route rendered only a title and the module — so copy written
 * on `/shop` or `/blog` was stored, reported as saved, and never displayed (PQ-5).
 *
 * Extracted rather than copied, deliberately (PQ-4 / AC-MOD09.04). This block is nine
 * enhancers, two hydration-repair observers and a delegated link handler, each of which
 * exists because of a specific defect. A second copy would drift from this one the first time
 * an enhancer was added, and the pillar would silently be the surface that lost it.
 *
 * HTML/CSS/JS here are admin-trusted content (not visitor input), rendered raw — the same
 * trust model as before; the CSP nonce, not sanitization, is the XSS control (threat model
 * T-T1).
 */
// A module's ISLAND (ADR-0093 / PERF-04): public markup it can only enhance with React
// (`ModuleEntry.islandEnhance`, gated on its `hydrationMarker`). The Providers feed-card
// side panel is the motivating case. Same trigger, re-run and teardown shape as the primitive
// mounts above, and — like them — reachable ONLY on this hydrated path: the page hydrated
// BECAUSE its html carries the marker (lib/hydration.ts). Core names no module.
function useModuleIslands(
  slug: string,
  html: string,
  hostRef: React.RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const islands = Object.values(moduleRegistry).filter(
      (entry) =>
        entry.islandEnhance && entry.hydrationMarker && html.includes(entry.hydrationMarker),
    );
    if (islands.length === 0) return;
    let cancelled = false;
    let cleanups: (() => void)[] = [];
    const teardown = () => {
      for (const fn of cleanups) fn();
      cleanups = [];
    };
    const apply = () => {
      teardown();
      for (const entry of islands) {
        const result = entry.islandEnhance!(document);
        if (result && typeof result === "object" && "then" in result) {
          void result.then((cleanup) => {
            if (cancelled) cleanup?.();
            else if (cleanup) cleanups.push(cleanup);
          });
        } else if (typeof result === "function") {
          cleanups.push(result);
        }
      }
    };
    apply();
    const container = hostRef.current;
    const observer = new MutationObserver(() => {
      if (!cancelled) apply();
    });
    if (container) observer.observe(container, { childList: true });
    return () => {
      cancelled = true;
      observer.disconnect();
      teardown();
    };
  }, [slug, html, hostRef]);
}

/**
 * The page's structured data, one `<script type="application/ld+json">` per node. Not
 * executable JS, so no nonce; every doc was serialised by core with `<` escaped
 * (`lib/jsonld/serialize`), which is the control against a value terminating the element.
 *
 * ONE component for every branch that renders a page (BACKLOG-0175): a module mount with
 * nothing authored used to take a branch that mounted the module and dropped every node —
 * the WebPage, the page's own entity, and the ItemList 0128 added — while the same mount
 * WITH authored copy rendered them all. /shop on rockstarblends said only `Organization`.
 */
// The page script on a client-side navigation (lib/page-script.ts, rules 4 to 6). Keyed on the
// arrival, not the body: a revalidation of the same entry runs nothing, leaving and coming back
// runs once, and nothing runs on a barred path (BACKLOG-0575).
function usePageScript(iife: string, slug: string) {
  const scriptRef = useRef<HTMLScriptElement | null>(null);
  const lastKey = useRef<string | null>(null);
  const location = useLocation();
  useEffect(() => {
    const key = pageScriptKey(location.key, slug);
    const el = scriptRef.current;
    const action = pageScriptAction(
      key,
      lastKey.current,
      !!el?.hasAttribute("data-tlr-ran"),
      !!iife,
      isScriptBarredPath(window.location.pathname),
    );
    if (action === "skip") return;
    lastKey.current = key;
    if (iife) noteAuthoredCodeRan(); // parser-run ("record") or run now: rule 6 arms either way
    if (action === "run") runPageScript(document, guardInlineScript(iife));
  }, [location.key, slug, iife]);
  return scriptRef;
}

export function JsonLdScripts({ docs }: { docs: string[] }) {
  return (
    <>
      {docs.map((doc, i) => (
        // `data-tlr-doc` — how the client reads this document back on hydration instead of
        // receiving it twice (BACKLOG-0205, lib/in-document PAGE_FIELDS.jsonLd).
        <script
          key={i}
          type="application/ld+json"
          data-tlr-doc={`page-jsonld-${i}`}
          dangerouslySetInnerHTML={{ __html: doc }}
        />
      ))}
    </>
  );
}

export function PageBody({
  slug,
  html,
  css,
  iife,
  nonce,
  jsonLd = [],
  children = null,
}: {
  slug: string;
  html: string;
  css: string;
  iife: string;
  nonce: string;
  jsonLd?: string[];
  /**
   * Rendered INSIDE the `[data-page]` wrapper, after the authored body. Used by a module
   * pillar to place the module's surface below its authored copy (MOD-09).
   *
   * Inside, and not as a sibling, for a specific reason: `buildIife` resolves the author's
   * script root with `querySelector('[data-page="slug"]')` — the FIRST match in document
   * order — and `slider-enhance` queries the BARE `[data-page]`. Two elements carrying the
   * same anchor is a silent wrong-element bug, which is exactly why the Text Hero's code slot
   * was given its own attribute rather than reusing this one (see lib/scope). One wrapper,
   * one anchor, no ambiguity — and the author's scoped SCSS reaches the module surface just
   * as it did when that wrapper was the module's own.
   */
  children?: React.ReactNode;
}) {
  // The stable host for the delegated link listener — React replaces the innerHTML nodes
  // beneath it, never the wrapper itself.
  const bodyRef = useRef<HTMLDivElement | null>(null);
  // The innerHTML container. The enhancer trigger watches THIS node's direct children, because
  // they are what React swaps underneath them (see usePageEnhancers).
  const htmlRef = useRef<HTMLDivElement | null>(null);
  usePageEnhancers(slug, html, htmlRef);
  useModuleIslands(slug, html, htmlRef);
  const scriptRef = usePageScript(iife, slug);
  useInternalLinkTransitions(bodyRef);


  return (
    <>
      {/* The YouTube poster preconnect, only where a poster shows (lib/poster-preconnect.ts). */}
      <PosterPreconnect html={html} />
      <div data-page={slug} ref={bodyRef}>
        {/* guardInlineStyle: a `</style>` inside authored CSS (a `content:` string, say) would
            close this element and turn the rest of the buffer into live markup. Same guard,
            same one helper, as the site layer in root.tsx — see app/lib/inline-guard.ts. */}
        {css ? (
          <style
            data-tlr-doc="page-css"
            dangerouslySetInnerHTML={{ __html: guardInlineStyle(css) }}
          />
        ) : null}
        {/* `data-tlr-doc` on this container, its <style> and its <script>: the client reads
            each back out of the document on hydration rather than receiving it a second time
            in the loader data (BACKLOG-0205, lib/in-document). */}
        <div
          ref={htmlRef}
          data-tlr-doc="page-html"
          dangerouslySetInnerHTML={{ __html: html }}
        />
        {/* ALT-03's mount host, and it is EMPTY ON PURPOSE. React declares no children for it,
            so the imperative `createRoot` the enhancer puts inside is an escape hatch React
            will not fight — it never reconciles children it was never given. Mounting into the
            authored container above instead would put a second root inside DOM React re-syncs,
            and the panel would disappear on exactly the swap that produced the D-15 defect.

            OUTSIDE the innerHTML container for the same reason, and rendered unconditionally:
            a host that appeared only when a mount point existed would be a node React adds and
            removes, which is a node the enhancer cannot hold across a re-render. It costs one
            empty div on every page. */}
        <div data-tlr-mount-host="" />
        {children}
        <JsonLdScripts docs={jsonLd} />
        {/* suppressHydrationWarning: the browser blanks the nonce attribute after parse
            (HYDRATE-01) — see the note in root.tsx. The nonce itself is unchanged and is
            still the XSS control for this author-supplied script (T-T1). */}
        <script
          ref={scriptRef}
          nonce={nonce}
          data-tlr-doc="page-iife"
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: markPageScript(guardInlineScript(iife)) }}
        />
      </div>
    </>
  );
}

export function PageView({
  slug,
  title,
  sectionLabel = null,
  subtitle = null,
  html,
  css,
  iife,
  nonce,
  jsonLd = [],
  heroLayout,
  heroMediaId,
  heroFocalX,
  heroFocalY,
  heroPreview = null,
  heroText = null,
  heroCode = null,
  headInBody = false,
}: {
  slug: string;
  title?: string;
  /**
   * The SECTION this page belongs to, when it is a module ITEM (a post under `/blog`) —
   * the pillar page's own title, resolved by the route. Present → the band carries this
   * label and the page's title stays in its column; null (an ordinary page) → today's
   * behaviour, the title itself docks. See lib/section-label.
   */
  sectionLabel?: string | null;
  /**
   * The page's on-page subtitle — one or two sentences under the title. Rendered whenever it
   * is set, on any page type: the FIELD decides, not a per-module check, so turning it on for
   * another kind of page is an authoring act rather than a code change. Null/absent renders
   * nothing at all and the page is byte-for-byte what it was (PP-8).
   */
  subtitle?: string | null;
  html: string;
  css: string;
  iife: string;
  nonce: string;
  // HERO-01 / HERO-02: the page's hero composition (mirrors pages.hero_layout).
  // 'image_hero' renders the full-bleed Image Hero (the hero owns the page title);
  // 'text_hero' renders the same arrival composed from authored copy (heroText), with
  // the image OPTIONAL; anything else renders the standard page. heroMediaId → the hero
  // image via the media endpoint, and serves both hero layouts.
  heroLayout?: string;
  heroMediaId?: string | null;
  // D-08: the hero focal point (0..1) for the mobile 4:5 crop; null = auto-centre.
  heroFocalX?: number | null;
  heroFocalY?: number | null;
  // BACKLOG-0594: the photo hero's preview (PageRead.hero_preview); null renders as before.
  heroPreview?: Parameters<typeof heroPhotoView>[3];
  // HERO-02: the Text Hero's authored copy, and its code slot already assembled
  // server-side (raw html, compiled+scoped css, IIFE js) — the client never receives
  // the source buffers.
  heroText?: HeroTextView | null;
  heroCode?: { html: string; css: string; iife: string } | null;
  // schema.org JSON-LD documents from feed bindings (Plan 1, AEO), already
  // serialized + `<`-escaped server-side. Rendered as application/ld+json data
  // scripts — not executable JS, so no nonce is needed (and the `<`-escaping in
  // feed-jsonld guards against a feed value terminating the script element).
  jsonLd?: string[];
  /**
   * BACKLOG-0505 — the body carries the page-head slot (lib/page-head-slot): the eyebrow, h1
   * and subtitle are drawn THERE, by core, and not at the top of the column. Decided on the
   * server (`RenderedPage.headInBody`). A hero page keeps its hero's title; the slot is dropped.
   */
  headInBody?: boolean;
}) {
  const imageHero = heroLayout === "image_hero";
  // A Text Hero renders only when there is something to render — the rule lives in
  // lib/hero-mode.ts (`heroRenders`) because root.tsx reads the same rule to stamp
  // `data-hero-mode` on <html> at render time. Falling through to the standard page shows
  // the author what they actually have.
  const textHero =
    !imageHero && heroRenders({ heroLayout, heroText, heroCode });
  // BACKLOG-0148 — the Text Hero's composition WITHOUT the arrival: an opening band in flow.
  // `heroRenders` is deliberately false for it (the site header stays, no data-hero-mode);
  // the same honest-empty rule applies — nothing to show falls through to the standard page.
  const textBanner =
    heroLayout === "text_banner" && (heroText != null || heroCode != null);
  // Widescreen hero rendition; null → gradient placeholder stand-in in CSS. On mobile
  // an art-directed 4:5 portrait crop (D-08) is swapped in via a second CSS background
  // layer (image-hero.scss) — honouring the author focal point, auto-centre when unset.
  // The crop is rendered + cache-bounded by the media serve path (?ar=4x5); using two
  // plain background layers keeps the scroll-settle mechanism untouched.
  // ONE definition of each rendition's URL. The preload below and the CSS background
  // MUST request byte-identical URLs or the browser fetches the hero twice — the
  // preload becomes pure waste and the page gets slower, not faster.
  // `use=hero` selects the hero encode quality (70 vs the content default of 82) from a
  // closed set in the serve route. It is on BOTH renditions and must stay on both: these
  // strings are also what the preload requests, and a mismatch of one character means the
  // browser fetches the hero twice, which is the note directly above this one.
  const heroImage = heroMediaId
    ? `/api/media/${heroMediaId}?w=1600&use=hero`
    : null;
  const heroImageMobile = heroMediaId
    ? `/api/media/${heroMediaId}?w=900&ar=4x5&use=hero` +
      (heroFocalX != null ? `&fx=${heroFocalX}` : "") +
      (heroFocalY != null ? `&fy=${heroFocalY}` : "")
    : null;
  // The hero is the LCP element on every page that has one, and it is a CSS
  // BACKGROUND — so the browser cannot discover it while parsing HTML. It must fetch
  // the stylesheet, parse it, match the rule, and only then start the image: the
  // longest possible discovery path for the one resource that decides the score.
  //
  // A preload moves discovery into the HTML. `media` selects the SAME rendition the
  // CSS will choose (600px is hero-shell.scss's breakpoint), so exactly one image is
  // preloaded and never both — a phone must not be made to fetch the widescreen hero,
  // which is a bug this component already had once. React 19 hoists <link> into <head>
  // from wherever it renders.
  const heroPreload =
    heroImage && heroImageMobile ? (
      <>
        <link
          rel="preload"
          as="image"
          href={heroImage}
          media={`(min-width: ${COMPOSE_PHONE + 1}px)`}
          fetchPriority="high"
        />
        <link
          rel="preload"
          as="image"
          href={heroImageMobile}
          media={`(max-width: ${COMPOSE_PHONE}px)`}
          fetchPriority="high"
        />
      </>
    ) : null;

  // BACKLOG-0594: with a preview, the photo hero's rungs replace the single preload above.
  const heroPhoto: HeroPhoto | null =
    imageHero || textHero ? heroPhotoView(heroMediaId, heroFocalX, heroFocalY, heroPreview) : null;
  const heroHead = heroPhoto ? <HeroPhotoHead photo={heroPhoto} /> : heroPreload;
  const heroReveal = heroPhoto ? <HeroPhotoReveal nonce={nonce} /> : null;

  // The authored body — the SAME component a module pillar renders (MOD-09), so the two
  // surfaces cannot drift apart on enhancers, scoping or the nonce.
  // BACKLOG-0505 — the head goes into the body's slot on a plain-layout page that asks for it;
  // under a hero the hero owns the title, so the slot is simply removed (still one h1).
  const anyHero = imageHero || textHero || textBanner;
  const headPlaced = headInBody && !anyHero;
  const bodyHtml = headPlaced
    ? placePageHead(html, { sectionLabel, title: title ?? null, subtitle })
    : headInBody
      ? html.split(PAGE_HEAD_SLOT).join("")
      : html;
  const body = (
    <PageBody
      slug={slug}
      html={bodyHtml}
      css={css}
      iife={iife}
      nonce={nonce}
      jsonLd={jsonLd}
    />
  );

  // Image-Hero composition (HERO-01): the hero owns the title (the named canon
  // exception); the content column follows below the full-bleed arrival.
  if (imageHero) {
    return (
      <>
        {heroHead}
        <ImageHero
          // Forces a full remount on every navigation to a new page (HERO-01/hero-settle's
          // own documented assumption — "a client-side nav to a new hero page gets a fresh
          // mount, which is correct"). Without this, two pages hitting the same shared
          // dynamic route (":slug" → page.tsx; ":parentSlug/:childSlug" → page.child.tsx)
          // reuse ONE PageView instance across navigation — React Router updates props, it
          // does not remount, so the hero enhancer (applied per navigation by usePageEnhancers) would bind the new page's state onto the old element.
          // The result: page 2's hero mounts with page 1's stale pastHero/locked/distance
          // still live, plus a second page's worth of scroll/wheel/touchmove/keydown
          // listeners layered over the first's — reported live as "the hero works on the
          // first page, then pages get confused clicking through, sometimes freezing on
          // mobile." `slug` is the page's own stable identity; keying on it makes the
          // hook's real lifecycle match what it already assumes about itself.
          key={slug}
          image={heroImage}
          imageMobile={heroImageMobile}
          photo={heroPhoto}
          title={title ?? ""}
          subtitle={subtitle}
        />
        {heroReveal}
        <div className="tlr-page-column tlr-hero-content">
          {/* EVERY width: the arrival <h1> over the image scrolls away with the hero, and this
              in-column page title takes its place at h3. aria-hidden so the arrival <h1> stays
              the single semantic heading (AEO).

              Was `tlr-hero-mobile-title` and phone-only, because the hero title used to dock
              into the header band at ≥600px and a column title would have duplicated it. The
              titleblock became `position: absolute` on 2026-08-11 and now leaves at every
              width, so the name was renamed rather than left to lie about who it serves —
              same call as `logo_media_id` → `image_media_id`. It is `-column-` now, matching
              the `-column-subtitle` directly below that it has always been paired with. */}
          {title ? (
            <div
              className="tlr-hero-column-title tlr-page-title-display"
              aria-hidden="true"
            >
              {title}
            </div>
          ) : null}
          {/* The deck again, in the column, where it reads as the page's opening line once the
              hero has scrolled away. A <div>, not an <h2>: the hero above already carries the
              semantic heading for this string, and two <h2>s with identical text would read to
              a screen reader and to a crawler as two sections. Same rule, same reason, as the
              mobile title directly above. */}
          {subtitle ? (
            <div
              className="tlr-page-subtitle tlr-hero-column-subtitle"
              aria-hidden="true"
            >
              {subtitle}
            </div>
          ) : null}
          {body}
        </div>
      </>
    );
  }

  // Text-Hero composition (HERO-02): the same arrival as the Image Hero, composed from
  // the author's copy. The page title is NOT rendered — it keeps every other job it has
  // (<title>, nav label, card, JSON-LD name) but the hero features the headline (John,
  // req 2), which is therefore the page's single <h1>.
  if (textHero) {
    return (
      <>
        {heroHead}
        <TextHero
          // Same fix as ImageHero above, same reason — see that comment. TextHero already
          // takes `slug` as a prop for its own scoping; `key` is a separate, React-internal
          // signal (never passed through as a real prop) that forces the remount.
          key={slug}
          image={heroImage}
          imageMobile={heroImageMobile}
          hero={
            heroText ?? { eyebrow: "", headline: "", paragraphs: [], cta: null }
          }
          code={heroCode}
          slug={slug}
          nonce={nonce}
          pageTitle={title ?? ""}
          photo={heroPhoto}
        />
        {heroReveal}
        <div className="tlr-page-column tlr-hero-content">
          {/* The hero's copy, again, in the column — where it reads as the page's opening
              once the arrival has scrolled away (John, 2026-08-12: "hero text should show its
              three text elements in main column after scroll … this change follows the hero
              image model"). Before this the column began at the blocks, so a reader who
              scrolled past the arrival lost the eyebrow, the headline and the opening line
              outright.

              THE IMAGE HERO'S MODEL, VERBATIM (page-view.tsx, the branch above) — and every
              part of it is load-bearing:

                · DIVS, NOT HEADINGS. The arrival's <h1> is the page's only one (the page title
                  is deliberately not rendered so the headline can be it). A second <h1> — or an
                  <h2> carrying the same string — would read to a screen reader and to a crawler
                  as a second section, on a product whose positioning is machine-readable
                  structure (BP-2).
                · aria-hidden, so the arrival keeps the semantic heading and this is presentation.
                · THE COLUMN'S OWN TYPE CLASSES, so the after-scroll copy is sized by the column
                  rather than by the hero.

              EACH ELEMENT IS INDEPENDENTLY CONDITIONAL, which is the house's honest-empty rule
              (the CTA two files over drops a half-filled pair rather than rendering a stub). John
              said "if they all exist"; rendering them all-or-nothing would hide a real headline
              because its author never wrote an eyebrow, which is the opposite of the ask.

              CTA AND CODE ARE ABSENT BY DESIGN. They belong to the arrival — and `code` is
              scoped to the slug by `data-hero-code`, so a second copy here would re-emit the
              author's CSS *and re-execute its IIFE*: a second execution, not a second element. */}
          {heroText?.eyebrow ? (
            <div
              className="tlr-page-eyebrow tlr-hero-column-eyebrow"
              aria-hidden="true"
            >
              {heroText.eyebrow}
            </div>
          ) : null}
          {heroText?.headline ? (
            <div
              // `--text` (John, 2026-08-18): the SAME third-class pattern the subtitle three
              // lines below already uses, for the identical reason — this bare pair also
              // renders the Image Hero's own in-column title (image-hero.scss), and a mobile
              // font-size tuned for pairing THAT with ITS subtitle briefly collided with THIS
              // one pairing with the eyebrow above it (the eyebrow came out bigger than the
              // headline on a phone). Without a third class, app.scss has no way to size the
              // two independently — exactly the trap the subtitle's own comment describes.
              className="tlr-hero-column-title tlr-page-title-display tlr-hero-column-title--text"
              aria-hidden="true"
            >
              {heroText.headline}
            </div>
          ) : null}
          {/* "p or quote underneath" — the FIRST paragraph only. The column is an opening, not
              a repeat of the whole arrival; the rest stays where the author put it. */}
          {heroText?.paragraphs?.[0] ? (
            <div
              // `--text` (John, 2026-08-16): the Image Hero's block above renders this exact
              // pair of classes for ITS OWN column subtitle (line ~633) and, per the compound
              // -selector comment on `.tlr-page-subtitle.tlr-hero-column-subtitle`
              // (image-hero.scss), deliberately outranks a bare `.tlr-hero-column-subtitle`
              // on specificity to hold IT at body size. The Text Hero's opening line wants a
              // DIFFERENT size (1.3×) — this third class is what lets app.scss target the
              // Text Hero's copy without touching the Image Hero's, which two features
              // silently sharing one class name cannot do on their own.
              className="tlr-page-subtitle tlr-hero-column-subtitle tlr-hero-column-subtitle--text"
              aria-hidden="true"
            >
              {heroText.paragraphs[0]}
            </div>
          ) : null}
          {body}
        </div>
      </>
    );
  }

  // The Text Banner (BACKLOG-0148): the same composition as the Text Hero, framed in flow
  // under the site header. No in-column echo of the copy — the band IS in the column's
  // flow, so the reader has already read it; a repeat would be the second-heading problem
  // the Text Hero's echo goes to such lengths to avoid.
  if (textBanner) {
    return (
      <>
        {heroPreload}
        <TextBanner
          key={slug}
          image={heroImage}
          imageMobile={heroImageMobile}
          hero={heroText ?? { eyebrow: "", headline: "", paragraphs: [], cta: null }}
          code={heroCode}
          slug={slug}
          nonce={nonce}
          pageTitle={title ?? ""}
        />
        <div className="tlr-page-column">{body}</div>
      </>
    );
  }

  // Normal page (Simple Text): the title is lifted into the docked header band
  // (in the column, centred — the docked treatment was rescinded 2026-08-11) so the no-hero
  // layout matches the MINIMIZED Image-Hero UX. The h1 sits OUTSIDE [data-page] so the page's
  // scoped author CSS can't restyle it (WYSIWYG parity with the Blocks editor title).
  //
  // A module ITEM (`sectionLabel`) inverts that ONE placement, and nothing else: the SECTION
  // takes the band and the item's own title stays in the column, because a post's title names
  // the post, not the site you are in (John, 2026-07-30). The eyebrow is ONE element in ONE
  // place in the DOM — in-column above the title, where it reads as the post's kicker at mobile
  // — and the same element is what the ≥600 rule lifts into the band. Two presentations, no
  // duplicated node, so the two can never disagree about their text.
  return (
    <>
      <div className="tlr-page-column">
        {headPlaced ? null : sectionLabel ? (
          <p className="tlr-page-eyebrow">{sectionLabel}</p>
        ) : null}
        {title && !headPlaced ? (
          <h1
            className={
              sectionLabel ? "tlr-page-title-display" : "tlr-page-title-display"
            }
          >
            {title}
          </h1>
        ) : null}
        {/* The deck. Directly under the h1 because it modifies it — which is also why it is
            rendered by CORE rather than by a module body: the module deliberately emits no
            headings, and an <h2> down there would be separated from the <h1> it belongs to. */}
        {subtitle && !headPlaced ? <h2 className="tlr-page-subtitle">{subtitle}</h2> : null}
        {body}
      </div>
    </>
  );
}
