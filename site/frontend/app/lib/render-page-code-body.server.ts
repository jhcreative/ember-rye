// Code-mode body assembly, and the pre-pillar body shape both content modes produce.
//
// Moved verbatim out of render-page.server.ts (BACKLOG-0233); behaviour unchanged.
import { compileString } from "sass";
import { buildIife, scopeCss } from "./scope.server";
import { expandFeeds, type FeedDataView } from "./feed-template";
import { eventJsonLd } from "./feed-events";
import { newsArticleJsonLd } from "./feed-jsonld";
import { expandGalleries } from "./gallery-render";
import { galleryTokenNamesInHtml } from "./content-placed-galleries";
import { imageGalleryJsonLd } from "./gallery-jsonld";
import {
  jsonLdOrigin,
  type FeedBinding,
  type GalleryBinding,
  type PageRead,
} from "./render-page-common.server";
import { fetchFeedData, type SiteBindings } from "./render-page-data.server";

/** The pre-pillar assembly product shared by both content modes. */
export interface AssembledBody {
  html: string;
  css: string;
  iife: string;
  jsonLd: string[];
  /** The LEAD section's markup on its own, and the body with that one part removed.
   *
   *  A module that owns a page's body may want the lead description somewhere other than the
   *  top of the flow — the product template puts it beside the gallery rather than under it.
   *  `html` above keeps its exact meaning (the whole body), so a module that does not ask for
   *  the split is completely unaffected.
   *
   *  Core still does the rendering. These are two views of markup core already produced; the
   *  module chooses a POSITION and never sees block data, exactly as `renderGallery` gives it
   *  a gallery it cannot hand-build (ADR-0046 §4). */
  leadBlockHtml: string;
  bodyWithoutLeadHtml: string;
  /** ECOM-REV-01 §6 — on a review target, the `Review` nodes (no `@context`) of the anchored
   *  feed's displayed reviews, which the owning module nests under `Product.review[]`. On such
   *  a page `jsonLd` carries NO standalone Review nodes for that feed — one node per review,
   *  attached to what it reviews. `[]` on every other page (they stay standalone in `jsonLd`). */
  reviewNodes: Record<string, unknown>[];
  /** BLOCKS-13 AC-01 — the same lift-out shape as leadBlockHtml/bodyWithoutLeadHtml, for the
   *  citations block instead of the lead section. A pillar page needs the citations block
   *  rendered AFTER the appended child-page nav, regardless of where the author placed it
   *  among the authored blocks — so the pillar tail lifts it out here and re-appends it past
   *  the nav (see the isPillar branch in fetchPage), rather than trusting authoring order.
   *  Empty string when the page carries no citations block (or in Code mode, which has no
   *  block concept at all — citations blocks are Blocks-mode only). */
  citationsBlockHtml: string;
  bodyWithoutCitationsHtml: string;
}

// Which feed names a Code-mode page's html actually loops over — `{{#feed.NAME}}` or
// `{{^feed.NAME}}` (feed-template.ts's own two loop forms). BIND-01 (2026-08-17): feeds
// are the FULL site registry now, not a page's own short list, so bulk-fetching every
// binding on every code-mode render (as a straight `siteBindings.feeds.map(fetch)` would)
// re-fetches feeds this page never references — the exact over-fetch a page-scoped list
// never had to guard against, because it only ever held what that page used. Fetch only
// the names this page's own html names.
function referencedFeedNames(html: string): Set<string> {
  const names = new Set<string>();
  const re = /\{\{[#^]feed\.([a-z][a-z0-9_-]*)\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) names.add(m[1]);
  return names;
}

// The gallery twin of referencedFeedNames — `{{gallery.NAME}}` (gallery-render.ts's own
// placeholder token, single-tag, no #/^/close pair unlike a feed loop). The scan itself lives
// in content-placed-galleries.ts, shared with the editor's "On this page" filter (PQ-4: one
// implementation of the predicate, not two that can drift apart).
const referencedGalleryNames = galleryTokenNamesInHtml;

/**
 * Code-mode body assembly — EXACTLY today's pipeline (AC-1, byte-for-byte). The
 * page's html buffer is expanded against feed loops, then gallery placeholders,
 * with css scoped and js IIFE-wrapped from the page buffers. Lifted verbatim out
 * of the old inline fetchPage body; the only change is returning the product
 * instead of falling through to the (now shared) pillar tail.
 */
export async function assembleCodeBody(
  apiUrl: string,
  page: PageRead,
  slug: string,
  request: Request,
  siteBindings: SiteBindings,
): Promise<AssembledBody> {
  let css = "";
  if (page.scss) {
    try {
      css = scopeCss(compileString(page.scss).css, page.slug);
    } catch (e) {
      console.error(`[CMS-03] SCSS compile error for ${slug}:`, e);
    }
  }

  // Feed bindings (Plan 1): fetch each (cached server-side), expand the authored
  // html's loops against the items, and emit JSON-LD from the same items.
  // BIND-01 (2026-08-17): bindings come from the SITE registry now, not page.feeds —
  // narrowed to the names this page's own html actually references (referencedFeedNames
  // above), so a render fetches only what it uses, not the whole site's feed list.
  const referenced = referencedFeedNames(page.html);
  const bindings: FeedBinding[] = siteBindings.feeds.filter((b) =>
    referenced.has(b.name),
  );
  const jsonLd: string[] = [];
  let authoredHtml = page.html;
  if (bindings.length > 0) {
    const results = await Promise.all(
      bindings.map((b) => fetchFeedData(apiUrl, b.name)),
    );
    const feedData: Record<string, FeedDataView> = {};
    bindings.forEach((b, i) => {
      const data = results[i];
      if (!data) return;
      feedData[b.name] = data;
      if (b.kind === "static" && b.feed_type === "reviews") {
        // BACKLOG-0217 — no JSON-LD. A code-mode page is never a review target, and a review
        // record names no product, so a Review here would have no `itemReviewed`: invalid to
        // schema.org, and reviews a site places about itself are self-serving to Google (18 on
        // rockstarblends.com's home). The cards still render; not a NewsArticle either.
      } else if (b.kind === "static" && b.feed_type === "events") {
        // FEEDS-05 — events emit an ItemList of schema.org Event. One node per feed
        // rather than one per record: a list of dates IS a list, and an answer engine
        // reading "what's coming up" wants the ordering, which loose nodes discard.
        const items = Array.isArray(data.items)
          ? (data.items as unknown as Record<string, unknown>[])
          : [];
        const ld = eventJsonLd(items);
        if (ld) jsonLd.push(ld);
      } else if (b.kind === "module") {
        // FEEDS-03d — a module feed carries arbitrary provider records; emitting a
        // generic NewsArticle for them would misdescribe the data (a TYPED module feed
        // would add its own JSON-LD, the way reviews does). Loop-expanded only, no LD.
      } else {
        const ld = newsArticleJsonLd(data);
        if (ld) jsonLd.push(ld);
      }
    });
    authoredHtml = expandFeeds(page.html, feedData);
  }

  // Gallery bindings (GALLERY-01): the system renders the semantic markup (the
  // author does NOT loop), expanding `{{gallery.NAME}}` placeholders — auto-append
  // for an unplaced one used to make sense (ADR-0021 Decision 6: "a gallery you
  // defined on this page but forgot to place"), because a page owned its own short
  // gallery list. BIND-01 (2026-08-17) ends that: galleries are the full SITE
  // registry now, and auto-appending every site gallery a page doesn't reference
  // would mean every page silently grows every OTHER page's galleries too — the
  // exact reason `referencedGalleryNames` below exists, mirroring the feed filter
  // just above. `expandGalleries`'s own auto-append branch is now unreachable here
  // by construction (every gallery passed to it already has a token in the html),
  // not deleted from the shared function — Blocks mode's own per-block gallery
  // lookup (below) never routed through the append branch either way.
  const referencedGalleries = referencedGalleryNames(authoredHtml);
  const galleries: GalleryBinding[] = siteBindings.galleries.filter((g) =>
    referencedGalleries.has(g.name),
  );
  if (galleries.length > 0) {
    const origin = jsonLdOrigin();
    authoredHtml = expandGalleries(
      authoredHtml,
      galleries,
      siteBindings.mediaDimensions,
    );
    for (const g of galleries) {
      const ld = imageGalleryJsonLd(g, origin);
      if (ld) jsonLd.push(ld);
    }
  }

  return {
    html: authoredHtml,
    css,
    iife: buildIife(page.js ?? "", page.slug),
    jsonLd,
    // CODE MODE HAS NO BLOCKS, so there is no lead section to lift out. Empty lead + the
    // whole body: a module asking for the split on a code-mode page places nothing extra and
    // still renders everything, rather than silently losing the body.
    leadBlockHtml: "",
    bodyWithoutLeadHtml: authoredHtml,
    reviewNodes: [],
    // Same reasoning for citations (BLOCKS-13) — Code mode has no block concept, so there is
    // never a citations block to lift out.
    citationsBlockHtml: "",
    bodyWithoutCitationsHtml: authoredHtml,
  };
}
