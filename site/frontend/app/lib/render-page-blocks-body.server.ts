// Blocks-mode body assembly: every block type, in authored order.
//
// Moved verbatim out of render-page.server.ts (BACKLOG-0233); behaviour unchanged.
import { compileString } from "sass";
import { buildIife, isolateBlockJs, scopeCss } from "./scope.server";
import { ctaFrameParts } from "./cta-frame";
import { escapeHtml } from "./html-escape";
import { eventJsonLd, renderEventCards, renderEventsBlock } from "./feed-events";
import { newsArticleJsonLd } from "./feed-jsonld";
import {
  REVIEWS_ANCHOR_ID,
  renderReviewForm,
  reviewNode,
  renderReviewCards,
  renderReviewsBlock,
} from "./feed-reviews";
import { renderGallery, renderInlineImage } from "./gallery-render";
import { imageGalleryJsonLd } from "./gallery-jsonld";
import { renderSection } from "./section-render";
import { renderTagsBlock } from "./tags-block-render";
import { collectHeadings } from "./heading-registry";
import { renderToc } from "./toc-render";
import { renderFaq } from "./faq-render";
import { faqPageJsonLd } from "./faq-jsonld";
import { renderCitations } from "./citations-render";
import { renderSignup } from "./signup-render";
import { renderBlockquote } from "./blockquote-render";
import { renderVideo } from "./video-render";
import { renderVideoGallery } from "./video-gallery-render";
import { videoGalleryJsonLd, videoJsonLd } from "./video-jsonld";
import { sectionTranscript } from "./video-timeline";
import { renderTable } from "./content-table-render";
import { renderCallout } from "./callout-render";
import { renderFacts } from "./facts-render";
import { renderCodeSample } from "./code-sample-render";
import { renderSmallprint } from "./smallprint-render";
import {
  jsonLdOrigin,
  type FeedBinding,
  type GalleryBinding,
  type PageBlock,
  type PageRead,
} from "./render-page-common.server";
import { hasLeadListenRow, isReviewTarget } from "./render-page-module.server";
import { fetchFeaturedPages, fetchFeedData, fetchTagCounts, type SiteBindings } from "./render-page-data.server";
import { NO_FEATURED, featuredResolver, namesFeaturedPage } from "./featured-page";
import type { AssembledBody } from "./render-page-code-body.server";
import { bespokePanel, renderFeedBlock, slugifyForId } from "./feed-cards";

/**
 * Blocks-mode body assembly (AC-2) — an ordered dispatch over `blocks[]` by
 * `block.type`. Each block emits a fragment; fragments concatenate IN STACK ORDER.
 * Image/Media blocks REUSE the shipped gallery/feed render + JSON-LD (PP-8, AC-6/
 * AC-7) — no new gallery/feed code. Code blocks contribute scoped css + IIFE js
 * exactly as the page buffers do in Code mode (AC-8, per-block now). The Section
 * is the one new emitter (section-render, AC-3/AC-4/AC-5). The existing pillar tail
 * runs on the assembled body unchanged (AC-2).
 */
export async function assembleBlocksBody(
  apiUrl: string,
  page: PageRead,
  slug: string,
  request: Request,
  siteBindings: SiteBindings,
): Promise<AssembledBody> {
  const blocks: PageBlock[] = Array.isArray(page.blocks) ? page.blocks : [];
  // BIND-01 (2026-08-17): the site registries, not page.galleries/page.feeds. Unlike
  // Code mode's bulk expand, Blocks mode only ever does a per-block named `.find()`
  // against these (below) — no auto-append, no bulk fetch — so passing the FULL
  // registry through unfiltered is correct as-is, not an over-fetch risk.
  const galleries: GalleryBinding[] = siteBindings.galleries;
  const feeds: FeedBinding[] = siteBindings.feeds;
  const origin = jsonLdOrigin();

  const htmlParts: string[] = [];
  const cssParts: string[] = [];
  const jsParts: { js: string; block: number }[] = [];
  const jsonLd: string[] = [];
  let videoGalleries = 0;
  // BACKLOG-0498: Video blocks counted in page order (the first owns the page's `?t=`), and the
  // page's own path, which a key moment's Clip url and its link share.
  let videoBlocks = 0;
  const pagePath = new URL(request.url).pathname;

  // Tags block (BLOCKS-09): fetch the published-page counts ONCE, only when the page
  // actually carries a Tags block (BP-3 — no wasted fetch otherwise). The chips reflect
  // the page's own assigned tags (page.tags), numbered by the published count.
  const tagCounts = blocks.some((b) => b.type === "tags")
    ? await fetchTagCounts(apiUrl)
    : new Map<string, number>();

  // BACKLOG-0447 AC-5: a film's "Featured in" resolves against the published pages, read ONCE and
  // only when some film names one (BP-3); the link and the VideoObject url follow the resolver.
  const featured = namesFeaturedPage(blocks) ? featuredResolver(await fetchFeaturedPages(apiUrl)) : NO_FEATURED;

  // TOC (BLOCKS-09): assign a stable anchor id to every Section heading in ONE pass, so
  // the Section renderer and the TOC block agree on ids (collectHeadings is the single
  // source — no drift). Cheap enough to run unconditionally; it also gives every heading a
  // deep-linkable anchor even on pages without a TOC block.
  const { headings, idsByBlock } = collectHeadings(blocks);

  // Citations (BLOCKS-10): number every citation ONCE from the FIRST Citations block, in
  // order, 1-based (cid → [n]). This single map is the authority for BOTH the inline `[n]`
  // markers (in Section paragraphs and FAQ answers) AND the Citations list's own numbers, so
  // they can never drift — a marker whose cid is absent here is dangling and drops. No
  // citations block → an empty map (every marker dangles → all drop, honest). `seenCiteRefs`
  // tracks which cids have already emitted their first-occurrence back-link anchor across the
  // WHOLE page (Sections + FAQ answers), so exactly one `id="cite-ref-{cid}"` is stamped.
  const citeNumbers = new Map<string, number>();
  const firstCitations = blocks.find((b) => b.type === "citations");
  if (firstCitations && firstCitations.type === "citations") {
    (firstCitations.citations ?? []).forEach((c, i) => {
      if (!citeNumbers.has(c.cid)) citeNumbers.set(c.cid, i + 1);
    });
  }
  const seenCiteRefs = new Set<string>();
  // BACKLOG-0374 — tables counted in render order, so two tables' cell notes never share an id.
  let tableOrdinal = 0;
  // Which sources the BODY actually references (BACKLOG-0123, the live half): the Citations
  // list's back-arrow may only link to an anchor that will exist, and a source whose marker
  // was edited away — two Rockstar posts, measured — must not offer a jump to nowhere. Walked
  // once here, order-independent, because a Citations block may sit above the sections that
  // reference it and `seenCiteRefs` fills only as the body renders.
  const referencedCids = new Set<string>();
  // GENERIC (BACKLOG-0340): every array and object in the tree is followed, so a cite in a
  // table cell, a callout body, a numbered step or an FAQ answer is seen without this walk
  // learning each block's field names — the field-by-field version missed the FAQ's
  // `questions` and would have missed every new block the same way. Strings are leaves.
  const walkInlines = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) walkInlines(child);
      return;
    }
    if (!node || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    if (n.type === "cite" && typeof n.cite_id === "string") referencedCids.add(n.cite_id);
    for (const value of Object.values(n)) {
      if (value && typeof value === "object") walkInlines(value);
    }
  };
  walkInlines(blocks);

  // The page's FIRST section — the only one that gets the drop cap. Its INDEX, not "block 0":
  // a page may open with a hero, an image or a gallery, and the lead panel is still the first
  // section after it. A page with no section has none, and nothing renders differently.
  const leadSectionIndex = blocks.findIndex((b) => b.type === "section");
  // BACKLOG-0568 — the page's FIRST media block. When it is a gallery it may start in the first screen, where 0112's
  // `content-visibility: auto` lays it out at a 213px placeholder for a frame and then shifts the page; it is
  // marked so app.scss keeps it visible. Every later gallery keeps the deferral.
  const firstMediaIndex = blocks.findIndex(
    (b) => b.type === "image" || b.type === "video" || b.type === "video_gallery",
  );
  // Where the lead section landed in `htmlParts` — NOT `leadSectionIndex`, which indexes
  // BLOCKS. A block can push more than one part (a feed pushes a title and a list), so the
  // two sequences drift apart the moment a page opens with anything but a section.
  let leadPartIndex = -1;
  // BACKLOG-0310 — an installed module (the blog, for its posts) asks for the lead Section's
  // platform CTAs as listen pills in one row. A page-level fact, asked once.
  const listenRow = leadSectionIndex >= 0 && hasLeadListenRow(page);
  let reviewsAnchorGiven = false;
  // ECOM-REV-01 — the anchored reviews feed on a review target (a sellable) carries "Add your
  // review" and the form mount beside it; `?review=sent` is the JS-off round trip landing
  // back here, and the form's place shows the thank-you instead.
  const reviewTarget = isReviewTarget(page);
  const reviewSent =
    reviewTarget && new URL(request.url).searchParams.get("review") === "sent";
  const reviewNodes: Record<string, unknown>[] = [];
  // BLOCKS-13 AC-01 — same idea as leadPartIndex, for every citations-block part. An array
  // (not a single index) because the loop does not special-case "only one citations block
  // allowed" — the workbench pins it to one in practice (BLOCKS-13 AC-04), but the render
  // tail should not silently drop a second one if it ever exists.
  const citationsPartIndexes: number[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    switch (block.type) {
      case "section": {
        // The one new emitter — escaped semantic prose (AC-3/AC-4/AC-5). Heading ids from
        // the registry are stamped so a TOC (BLOCKS-09) can anchor to them.
        if (i === leadSectionIndex) leadPartIndex = htmlParts.length;
        htmlParts.push(
          renderSection(
            block,
            idsByBlock.get(i),
            citeNumbers,
            seenCiteRefs,
            i === leadSectionIndex,
            // BACKLOG-0111: the page's OWN media sizes (not the site registry's), so a
            // floated figure reserves its box before its bytes arrive.
            page.media_dimensions,
            listenRow,
          ),
        );
        break;
      }
      case "image": {
        if (block.gallery_name) {
          // Reuse the shipped gallery render + JSON-LD for the named binding (AC-6).
          const g = galleries.find((b) => b.name === block.gallery_name);
          if (!g) {
            // DOD-5: a reference to a missing binding is honest empty + a warning,
            // never a 500 or a half-render.
            console.warn(
              `[BLOCKS-02] image block ${i}: gallery_name "${block.gallery_name}" not found in the site gallery registry — skipped`,
            );
            break;
          }
          htmlParts.push(
            renderGallery(g, siteBindings.mediaDimensions, { firstScreen: i === firstMediaIndex }),
          );
          const ld = imageGalleryJsonLd(g, origin);
          if (ld) jsonLd.push(ld);
        } else if (block.media_id) {
          // Inline-single image → one accessible <figure> (AC-6), in the block's own FIT
          // (BACKLOG-0201). A "whole image" block needs its media's intrinsic pair to reserve
          // the real box; that comes from THIS page read's `media_dimensions` sidecar, which
          // is scoped to exactly these blocks. The site map is merged underneath only because
          // it is already in hand and costs nothing — it covers gallery media, so it can
          // only ever fill a gap, never contradict the page's own answer.
          htmlParts.push(
            renderInlineImage(
              block.media_id,
              block.alt ?? "",
              block.title,
              block.caption,
              block.fit,
              { ...siteBindings.mediaDimensions, ...(page.media_dimensions ?? {}) },
            ),
          );
        } else {
          console.warn(
            `[BLOCKS-02] image block ${i}: no gallery_name or media_id — skipped`,
          );
        }
        break;
      }
      case "media": {
        if (block.feed_name) {
          // Reuse the shipped feed fetch + loop render + JSON-LD (AC-7). The feed's
          // loop template is the site-level binding's; in Blocks mode there is no
          // author html buffer, so we render a default item list against the data.
          const data = await fetchFeedData(
            apiUrl,
            block.feed_name,
            block.count,
          );
          const binding = feeds.find((b) => b.name === block.feed_name);
          if (!data || !binding) {
            console.warn(
              `[BLOCKS-02] media block ${i}: feed "${block.feed_name}" unavailable — honest empty`,
            );
            break;
          }
          const items = Array.isArray(data.items)
            ? (data.items as unknown as Record<string, unknown>[])
            : [];
          const window = block.count ?? binding.count;
          const wantsPanel = block.placement === "panel" && !!block.panel;
          const isReviews =
            binding.kind === "static" && binding.feed_type === "reviews";
          const isEvents =
            binding.kind === "static" && binding.feed_type === "events";
          // EVERY FEED KIND MAY GO IN A PANEL (John, 2026-08-12: "CTA Stay should be able to
          // pick any feed"; ADR-0085). FEEDS-04 and BACKLOG-0078 both refused reviews and
          // events here, on the reasoning that their bespoke cards are built for a rail and
          // not for a 440px drawer. That objection was about the CONTAINER, and the container
          // is what changes: in a panel the rail becomes a stack, so the card keeps its own
          // composition and simply stops being asked to scroll sideways in a drawer.
          if (isEvents) {
            // FEEDS-05 — an events feed renders the bespoke event-card rail (the system
            // renders it, not the author's template), plus ONE ItemList of schema.org
            // Event covering the same window the cards show, so the human and machine
            // halves describe the same set (PQ-5 parity).
            //
            // The JSON-LD is emitted for BOTH containers, and that is deliberate: the
            // records are on the page either way, and a machine reader does not open a
            // drawer. Skipping it for the panel would make the structured data disagree
            // with the page depending on where the author put the block.
            const shown = items.slice(0, Math.max(0, window ?? items.length));
            htmlParts.push(
              wantsPanel
                ? bespokePanel(
                    "tlr-events",
                    block.feed_name,
                    block.panel!,
                    renderEventCards(items, window),
                    `${slugifyForId(block.feed_name)}-${i}`,
                  )
                : renderEventsBlock(
                    block.feed_name,
                    items,
                    window,
                    binding.title,
                  ),
            );
            const ld = eventJsonLd(shown);
            if (ld) jsonLd.push(ld);
          } else if (isReviews) {
            // FEEDS-03c — a reviews feed renders as the bespoke review-card gallery (the
            // system renders it, not the author's template), + one schema.org Review each.
            // The feed's own title becomes the gallery heading (it travels with the feed).
            htmlParts.push(
              wantsPanel
                ? bespokePanel(
                    "tlr-reviews",
                    block.feed_name,
                    block.panel!,
                    renderReviewCards(items, window, block.feed_name),
                    `${slugifyForId(block.feed_name)}-${i}`,
                  )
                : renderReviewsBlock(
                    block.feed_name,
                    items,
                    window,
                    binding.title,
                    // ECOM-PDP-01 — the page's ONE reviews anchor goes to the first reviews
                    // feed placed inline; a rating link ("18 reviews") jumps here wherever the
                    // author put it. A second feed, or one in a panel, gets none.
                    reviewsAnchorGiven ? null : REVIEWS_ANCHOR_ID,
                    // ECOM-REV-01 — and the anchored one, on a review target, gets the link.
                    !reviewsAnchorGiven && reviewTarget,
                  ),
            );
            if (!wantsPanel && !reviewsAnchorGiven && reviewTarget) {
              // The form mount, right after the section it belongs to: with JS off it is the
              // inline form the link's `#review-form` scrolls to; with JS the mount becomes
              // the side panel the link opens. One per page, like the anchor.
              htmlParts.push(renderReviewForm(page.id, block.feed_name, reviewSent));
            }
            // ECOM-REV-01 §6 — on a review target the ANCHORED feed's reviews are reviews OF
            // the product: their nodes go to the owning module to nest under Product.review[]
            // (their subject). BACKLOG-0217 — every OTHER reviews feed emits no Review at all:
            // a record names no product, so a standalone node would have no `itemReviewed`
            // (invalid, and self-serving review markup to Google). The cards still render.
            const nestUnderTarget = !wantsPanel && !reviewsAnchorGiven && reviewTarget;
            if (!wantsPanel) reviewsAnchorGiven = true;
            if (nestUnderTarget) {
              for (const rec of items.slice(
                0,
                Math.max(0, window ?? items.length),
              )) {
                const node = reviewNode(rec);
                if (node) reviewNodes.push(node);
              }
            }
          } else {
            // FEEDS-02c — render with the binding's per-feed composed template (if the
            // author styled it) and this placement's count; items go in a horizontal
            // scroller. The binding's item_css is author CSS → scoped + emitted alongside.
            // The feed's optional headline (its `title`) renders first — the same
            // `.tlr-gallery-title` a gallery uses, so any titled feed reads like a gallery.
            // The feed's headline belongs to the INLINE placement. In a panel the heading
            // is the panel's own title, and emitting both would say the same thing twice —
            // once on the page beside a button, once inside the drawer it opens.
            const feedTitle = (binding.title ?? "").trim();
            // The title stays a SIBLING before the section (the `.tlr-gallery-title` rhythm a
            // gallery shares); the section names it by id (BACKLOG-0159) — a landmark may be
            // labelled by an element outside itself, and moving the heading in would move it
            // out of the layout every gallery title shares.
            const feedTitleId = `feed-title-${slugifyForId(block.feed_name)}-${i}`;
            if (feedTitle && !wantsPanel) {
              htmlParts.push(
                `<h2 class="tlr-gallery-title" id="${feedTitleId}">${escapeHtml(feedTitle)}</h2>`,
              );
            }
            htmlParts.push(
              renderFeedBlock(block.feed_name, data, {
                itemHtml: binding.item_html,
                count: window,
                labelledBy: feedTitle && !wantsPanel ? feedTitleId : null,
                // In a panel the region is the panel's, named by the panel's own title (the
                // feed's headline is suppressed there — one heading, once).
                label: wantsPanel ? null : feedTitle || block.feed_name,
                // A static/custom or module feed carries ARBITRARY record keys, not the
                // fixed RSS field set — so its item template must interpolate against the
                // record's own keys (renderRecord), never the RSS FIELD_KEYS (renderItem).
                // Only an rss feed uses the fixed-field + raw-html renderer.
                useRecord: binding.kind !== "rss",
                placement: wantsPanel ? "panel" : "inline",
                panel: wantsPanel ? block.panel : null,
                scope:
                  binding.kind === "module" ? (binding.scope ?? null) : null,
                mountId: wantsPanel
                  ? `${slugifyForId(block.feed_name)}-${i}`
                  : undefined,
                // MOD-11 Fork 1 — the discriminator openRecordFeedCard branches presentation
                // on. Null for rss/static feeds, unchanged behavior for them.
                moduleKey:
                  binding.kind === "module" ? binding.module_key : null,
              }),
            );
            if (binding.item_css) {
              try {
                cssParts.push(
                  scopeCss(compileString(binding.item_css).css, page.slug),
                );
              } catch (e) {
                console.error(
                  `[FEEDS-02c] feed "${block.feed_name}" item_css compile error:`,
                  e,
                );
              }
            }
            // A module feed (FEEDS-03d) carries arbitrary provider records — no generic
            // NewsArticle assumption (a typed module feed would add its own LD, like reviews).
            if (binding.kind !== "module") {
              const ld = newsArticleJsonLd(data);
              if (ld) jsonLd.push(ld);
            }
          }
        } else {
          // MediaBlock is feed-only (the inline embed_url path retired — ADR-0035/BLOCKS-12);
          // a single video is now the dedicated VideoBlock case below.
          console.warn(`[BLOCKS-02] media block ${i}: no feed_name — skipped`);
        }
        break;
      }

      // BACKLOG-0078 — a placeable TRIGGER for an already-configured feed.
      //
      // Deliberately routed through `renderFeedBlock(..., placement: "panel")`, the SAME call
      // the media block makes. Not a parallel implementation: the mount markup, the JS-off
      // fallback (a <dialog> is display:none until showModal(), so with no JS the mount is a
      // plain div of live rows), the button-not-link trigger that keeps Orly's L-1 unreachable,
      // and the escaping all come from one place. `MOUNTABLE_PRIMITIVES` stays ["side-panel"] —
      // core learns no new primitive, a second block learns to generate the same mount.
      //
      // What this block does NOT do is define a source. `feed_name` references a binding
      // in the site registry (site_settings.feeds, BIND-01), so it adds no new way to
      // reach data and no new trust boundary.
      case "panel": {
        const data = await fetchFeedData(apiUrl, block.feed_name, block.count);
        const binding = feeds.find((b) => b.name === block.feed_name);
        if (!data || !binding) {
          console.warn(
            `[BACKLOG-0078] panel block ${i}: feed "${block.feed_name}" unavailable — honest empty`,
          );
          break;
        }
        // A CTA STAY MAY OPEN ANY FEED (John, 2026-08-12; ADR-0085). This case used to refuse
        // a reviews or events feed outright — the media block could fall back to inline, and
        // a panel block IS the panel, so there was nothing to fall back to and it rendered
        // NOTHING. The author saw a configured block and a public page with no trigger on it,
        // and the only explanation was a server-side console line (John found exactly that).
        //
        // Refusing was the honest half of a wrong premise. The objection was never to the
        // CARD, it was to the RAIL — and a panel does not have one.
        // THE PAGE-SIDE FRAME (ADR-0085) — what you say before the click. `panel.title` /
        // `panel.intro` still describe the DRAWER; these describe the page. The nesting is
        // the rule: top level is before the click, `panel.*` is after.
        //
        // GROUPED WITH THE TRIGGER, not pushed separately — the image, the headline, the
        // description and the button now read as ONE composed block (John, 2026-08-13):
        // the trigger sits inside `.tlr-cta-panel-content` beside the copy it belongs to,
        // and the image spans the full height of that content rather than just the copy
        // above the button. `panelHtml` collects the trigger + its hidden drawer from
        // whichever branch below produces it; the wrapper is written once, after.
        const frameParts = ctaFrameParts(
          block.title ?? "",
          block.description ?? "",
          block.image ?? null,
          "tlr-cta",
        );

        let panelHtml = "";
        const bespokeType =
          binding.kind === "static" &&
          (binding.feed_type === "reviews" || binding.feed_type === "events")
            ? binding.feed_type
            : null;
        if (bespokeType) {
          // Same cast the media case makes one branch up: `data.items` is typed FeedItemView
          // for every feed kind, which is a type lie for the open-record kinds and is why the
          // bespoke renderers take an untyped record bag.
          const items = Array.isArray(data.items)
            ? (data.items as unknown as Record<string, unknown>[])
            : [];
          const window = block.count ?? binding.count;
          panelHtml = bespokePanel(
            bespokeType === "events" ? "tlr-events" : "tlr-reviews",
            block.feed_name,
            block.panel,
            bespokeType === "events"
              ? renderEventCards(items, window)
              : renderReviewCards(items, window, block.feed_name),
            `${slugifyForId(block.feed_name)}-${i}`,
          );
          // The structured data travels with the records, not with the container — see the
          // media case. A machine reader never opens the drawer.
          // BACKLOG-0217 — reviews in a drawer emit none: no record names its product, so a
          // standalone Review would have no `itemReviewed`.
          if (bespokeType === "events") {
            const shown = items.slice(0, Math.max(0, window ?? items.length));
            const ld = eventJsonLd(shown);
            if (ld) jsonLd.push(ld);
          }
        } else {
          panelHtml = renderFeedBlock(block.feed_name, data, {
            itemHtml: binding.item_html,
            count: block.count ?? binding.count,
            useRecord: binding.kind !== "rss",
            placement: "panel",
            panel: block.panel,
            scope: binding.kind === "module" ? (binding.scope ?? null) : null,
            mountId: `${slugifyForId(block.feed_name)}-${i}`,
          });
          if (binding.item_css) {
            try {
              cssParts.push(
                scopeCss(compileString(binding.item_css).css, page.slug),
              );
            } catch (e) {
              console.error(
                `[BACKLOG-0078] feed "${block.feed_name}" item_css compile error:`,
                e,
              );
            }
          }
          // No feed HEADLINE here, by construction. In a panel the heading is the panel's
          // own title; emitting both would say the same thing twice — once beside the
          // button, once inside the drawer it opens.
        }

        htmlParts.push(
          frameParts
            ? `<div class="tlr-cta-panel">${frameParts.img}` +
                `<div class="tlr-cta-panel-content">${frameParts.heading}${frameParts.body}${panelHtml}</div>` +
                `</div>`
            : panelHtml,
        );
        break;
      }
      case "video": {
        // A single YouTube video (BLOCKS-12) — the click-to-load privacy facade. The SSR
        // output is poster + a real play <button> ONLY (no iframe, no YouTube network at
        // rest, AC-4); page-view.tsx lazily hydrates it so a click swaps in the
        // youtube-nocookie player (AC-5). Honest-empty when the id is blank.
        const first = ++videoBlocks === 1;
        htmlParts.push(renderVideo(block, featured, { first }));
        // VideoObject JSON-LD from the same block (BACKLOG-0396), only for a complete film. Its
        // transcript (0498) is the text of the first Section carrying the anchor it names.
        const anchored = block.transcript_anchor
          ? blocks.find((b) => b.type === "section" && b.anchor === block.transcript_anchor)
          : undefined;
        const transcript = anchored ? sectionTranscript(anchored) : null;
        const videoLd = videoJsonLd(block, origin, featured, { path: pagePath, first, transcript });
        if (videoLd) jsonLd.push(videoLd);
        break;
      }
      case "video_gallery": {
        // A strip of films (BACKLOG-0393): the shared slider rail, each frame the facade above,
        // a press opens the house lightbox. Nothing third-party at rest; honest-empty with no film.
        // Its ordinal among the page's galleries keys its heading's id (L-5).
        htmlParts.push(renderVideoGallery(block, ++videoGalleries, featured));
        // An ItemList of the films' VideoObjects (BACKLOG-0396), in the order the page shows them.
        const galleryLd = videoGalleryJsonLd(block, origin, featured);
        if (galleryLd) jsonLd.push(galleryLd);
        break;
      }
      case "tags": {
        // Secondary-nav chips of the PAGE's own assigned tags (BLOCKS-09). Reflects
        // page.tags (already ordered by the backend); the count is the published-page
        // count. Honest-empty when the page is untagged (renderTagsBlock returns "").
        const pageTags = Array.isArray(page.tags) ? page.tags : [];
        htmlParts.push(
          renderTagsBlock(
            pageTags.map((t) => ({
              slug: t.slug,
              name: t.name,
              count: tagCounts.get(t.slug) ?? 0,
            })),
            block.label,
          ),
        );
        break;
      }
      case "toc": {
        // In-page table of contents derived from the page's Section headings (BLOCKS-09),
        // collapsed-by-default but fully in the DOM. Honest-empty when there are no headings.
        htmlParts.push(renderToc(block, headings));
        break;
      }
      case "faq": {
        // A collapsed-by-default Q&A accordion (BLOCKS-09), fully in the DOM. Emits FAQPage
        // JSON-LD from the same questions (Madi/AEO) — pushed to jsonLd[], auto-injected by
        // PageView. Honest-empty when no question has a prompt.
        htmlParts.push(renderFaq(block, citeNumbers, seenCiteRefs));
        const ld = faqPageJsonLd(block);
        if (ld) jsonLd.push(ld);
        break;
      }
      case "citations": {
        // A collapsed-by-default numbered source list (BLOCKS-09), fully in the DOM. Each
        // <li> carries id="cite-{cid}" (the inline-ref back-link anchor, BLOCKS-10). Honest-
        // empty when no citation has a title.
        // BLOCKS-13 AC-01: record where this part landed, same tracking `leadPartIndex` uses
        // for the lead section — the pillar tail below lifts it back out so it can render
        // AFTER the child-page nav instead of at its authored position.
        citationsPartIndexes.push(htmlParts.length);
        htmlParts.push(renderCitations(block, citeNumbers, referencedCids));
        break;
      }
      case "table": {
        // A content table (BACKLOG-0340): caption, scoped headers, rich cells. Its cites thread
        // the same map and first-occurrence set as the prose, in render order.
        // BACKLOG-0374: the table's ordinal on the page keys its cell notes' mount ids.
        htmlParts.push(renderTable(block, citeNumbers, seenCiteRefs, tableOrdinal++));
        break;
      }
      case "callout": {
        // A titled aside (BACKLOG-0340) at the reading measure; its p/ul/ol body renders
        // through the Section's own emitter, threading the same cite map and anchor set.
        htmlParts.push(renderCallout(block, citeNumbers, seenCiteRefs));
        break;
      }
      case "facts": {
        // Label and value rows as a <dl> (BACKLOG-0506): escaped text, links through the shared
        // allow-list. Honest-empty when no row has both a label and a value.
        htmlParts.push(renderFacts(block));
        break;
      }
      case "code_sample": {
        // A code sample (BACKLOG-0417): <figure><pre><code>, every character escaped, the
        // whitespace verbatim, no highlighting JS. Honest-empty when the code is blank.
        htmlParts.push(renderCodeSample(block));
        break;
      }
      case "smallprint": {
        // Small print (BACKLOG-0414): one paragraph of fine print through the paragraph's own
        // emitter, threading the same cite map and anchor set. Honest-empty when it says nothing.
        htmlParts.push(renderSmallprint(block, citeNumbers, seenCiteRefs));
        break;
      }
      case "blockquote": {
        // A featured quote (BLOCKS-11) — semantic <figure>/<blockquote cite>/<figcaption>,
        // every value escaped; the source link via the shared href allow-list. Honest-empty
        // when the quote text is blank.
        htmlParts.push(renderBlockquote(block));
        break;
      }
      case "signup": {
        // Email signup (ECOM-FRESH-M1b) — centered h2, optional copy, field + button on one line.
        // A real <form> with a real action, so it works with JS off; the enhancer upgrades it to an
        // in-place confirmation. Honest-empty when the heading is blank.
        // The form names ITS block (page id + index), never a list: the server reads the
        // destination off the stored block (BACKLOG-0429).
        htmlParts.push(renderSignup(block, { pageId: page.id, blockIndex: i }));
        break;
      }
      case "code": {
        // Code block: raw HTML admin-trusted + scoped css + IIFE js, EXACTLY the
        // per-page Code mode, now per-block (AC-8, ADR-0005 unchanged). The trust
        // boundary is identical — html is concatenated verbatim into the single
        // trusted body string; scss is scoped to the same [data-page] wrapper; js
        // is IIFE-wrapped against the same wrapper.
        if (block.html) htmlParts.push(block.html);
        if (block.scss) {
          try {
            cssParts.push(scopeCss(compileString(block.scss).css, page.slug));
          } catch (e) {
            console.error(
              `[BLOCKS-02] code block ${i}: SCSS compile error for ${slug}:`,
              e,
            );
          }
        }
        if (block.js) jsParts.push({ js: block.js, block: i + 1 });
        break;
      }
      default:
        // Exhaustive narrowing over the generated PageBlock union (AC-10): an
        // unhandled block type is a COMPILE error, not a silent skip.
        assembleNeverBlock(block, i);
    }
  }

  // One IIFE against the page wrapper (AC-8), each block's JS in its own scope inside it
  // (BACKLOG-0424). No parts → an empty IIFE, byte-equivalent to a Code-mode page with empty js.
  const iife = buildIife(isolateBlockJs(jsParts), page.slug);

  return {
    html: htmlParts.join(""),
    css: cssParts.join("\n"),
    iife,
    jsonLd,
    leadBlockHtml: leadPartIndex >= 0 ? htmlParts[leadPartIndex] : "",
    reviewNodes,
    // Every part except the lead, in order. A page with no section yields the whole body,
    // so a module placing the two halves still renders everything the author wrote.
    bodyWithoutLeadHtml:
      leadPartIndex >= 0
        ? htmlParts.filter((_, at) => at !== leadPartIndex).join("")
        : htmlParts.join(""),
    // BLOCKS-13 AC-01 — the citations block(s), lifted out the same way. Empty string when
    // the page carries none (fetchPage's isPillar branch appends this AFTER the child-page
    // nav; a non-pillar page never reads it — `assembled.html` above still carries the
    // citations block at its authored position for that path, unaffected by this story).
    citationsBlockHtml: citationsPartIndexes
      .map((at) => htmlParts[at])
      .join(""),
    bodyWithoutCitationsHtml:
      citationsPartIndexes.length > 0
        ? htmlParts
            .filter((_, at) => !citationsPartIndexes.includes(at))
            .join("")
        : htmlParts.join(""),
  };
}

function assembleNeverBlock(block: never, index: number): void {
  // DOD-5 runtime backstop: a malformed-but-typed block is skipped with a warning,
  // never a 500/half-render. AC-10's exhaustive narrowing makes an *unknown* type a
  // compile error; this catches a *typed-but-malformed* block at runtime.
  console.warn(
    `[BLOCKS-02] block ${index}: unhandled type ${JSON.stringify(block)} — skipped`,
  );
}
