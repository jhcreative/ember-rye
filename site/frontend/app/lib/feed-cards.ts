// Feed panels and cards: the default RSS card, the open-record card and row, the product image,
// and the panel a feed block renders into. Pure string builders, no fetch, no state.
//
// Moved verbatim out of render-page.server.ts (BACKLOG-0233); behaviour unchanged.
import { moduleRegistry } from "../modules/index";
import { renderItem, renderRecord, type FeedDataView, type FeedItemView } from "./feed-template";
import { escapeHtml } from "./html-escape";
import { articleNameLink, facetRowHtml, openRecordAlias } from "./feed-card-parts";
import { CROP_WIDTHS, croppedSrc, responsiveSrc } from "./media-url";
import { safeHref } from "./section-render";
import { sliderShell } from "./slider";
import { renderVideo } from "./video-render";
import { MQ_MOBILE } from "./breakpoints";

// System-owned feed markup for a Media(feed) block. In Code mode the AUTHOR writes
// the loop in their html buffer (trusted, ADR-0005); in Blocks mode there is no
// author buffer, so the SYSTEM bakes the anchor in — the same posture as
// renderGallery owning the gallery markup. Because the system owns the <a>, the
// system is responsible for the href: this is a NEW untrusted-at-render surface
// vs. Code mode (BLOCKS-02 Finding-1, Orly HIGH).
//
// SECURITY — why this is safe (third-party content, the one place the
// admin-is-trusted assumption does NOT hold, pedagogical per the override):
//   - link  → routed through safeHref() (the SAME allow-list as core/href and the
//     Section renderer — https://, '/…', '#…' only). An unsafe scheme
//     (javascript:/data:/vbscript:/http:/'//host') fails closed: we OMIT the <a>
//     wrapper entirely and render the title as plain escaped text, never a live
//     href (defense-in-depth layer 2; rss.py blanks it at the boundary in layer 1).
//   - title → escapeHtml(): a <script> in a feed title lands inert as text.
//   - description_html → emitted raw, and ONLY this field, because rss.py has
//     already bleach-sanitized it (the established Code-mode contract).
// Extract an 11-char YouTube video id from a watch / youtu.be / embed / shorts URL, or null.
// STRICT: only a bare 11-char id ([A-Za-z0-9_-]{11}) is accepted — the same shape the VideoBlock
// edge and the facade enhancer enforce — so a third-party feed link can never inject anything
// but a validated id into the embedded facade (the id is re-validated again at play time).
function youtubeIdFromUrl(url: string): string | null {
  const m = url.match(
    /(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&/#]|$)/,
  );
  return m ? m[1] : null;
}

function leadImageOf(item: FeedItemView): string {
  return item.image ?? openRecordAlias(item, "image_url");
}

// THE MODULE-IMAGE SEAM (BACKLOG-0070).
//
// Core cards are handed a media id and build renditions; module feeds were handed a URL that
// had already been rendered, at full size — so every image a module put on a page was the
// original file. Measured on a five-portrait panel: 549,999 B served where 12,776 B was
// available, a 97.7% reduction the variant pipeline could already produce. It was never asked.
//
// WHY A SECOND KEY INSTEAD OF REDEFINING `image_url`. `image_url` legitimately carries
// EXTERNAL addresses — an inbound reviews feed renders third-party avatars through it, and
// `feed-reviews.test.ts` asserts both that path and that a `javascript:` scheme is dropped.
// Those images are not ours and have no renditions. So the contract distinguishes an image we
// OWN from one we merely LINK: an internal image carries `image_media_id` and gets the set
// built here; an external one keeps its single URL and renders exactly as before.
//
// A BARE ID, not an object. The alternative considered was `{media_id, focal_x, focal_y, alt}`
// to anticipate focal points and alt text without a second migration. Rejected for now on the
// evidence: providers have no focal columns (a portrait crops centre — Jony's call, not a
// performance pass's), and ALBUM-03.07's decorative-cover rule means alt is deliberately
// unsettled for a clinician's photograph. An object would be inventing two fields to carry
// values nobody has decided. **This is Cesar's call to ratify — see ADR-0083.**
//
// WIDTHS come from `CROP_WIDTHS` unchanged. `?ar=4x5` is served at 400 and 900 ONLY; any other
// width silently returns an UNCROPPED original, which is the same fail-toward-the-largest-file
// shape this ticket exists to close. Deriving from the constant is what stops a future edit
// reintroducing it.
function moduleImageTag(item: FeedItemView, cls: string): string {
  const mediaId = openRecordAlias(item, "image_media_id").trim();
  if (mediaId) {
    const [w1, w2] = CROP_WIDTHS;
    const src = croppedSrc(mediaId, w1);
    const srcset = `${croppedSrc(mediaId, w1)} ${w1}w, ${croppedSrc(mediaId, w2)} ${w2}w`;
    return (
      `<img class="${cls}" src="${escapeHtml(src)}" ` +
      `srcset="${escapeHtml(srcset)}" sizes="${w1}px" alt="" loading="lazy">`
    );
  }
  // No internal id: an external URL renders as it always has, or the no-cover treatment.
  // A module image with neither is NEVER a broken <img> (the ALBUM-03 rule).
  const safeImg = safeHref(leadImageOf(item));
  return safeImg
    ? `<img class="${cls}" src="${escapeHtml(safeImg)}" alt="" loading="lazy">`
    : `<div class="${cls} tlr-feed-img-empty" aria-hidden="true"></div>`;
}

function summaryHtmlOf(item: FeedItemView): string {
  // RSS: server-sanitized HTML, safe to emit raw. Record: plain text, escaped on emit.
  if (item.description_html) return item.description_html;
  return escapeHtml(openRecordAlias(item, "description"));
}

// The OPEN-RECORD card — a module/static feed's default composition (John, 2026-08-10).
//
// Different from the RSS card in kind, not in decoration, because the item is a different
// thing. An RSS item is an article you are being invited to READ, so its title is the link
// and its summary is the point. A module record is a THING you are being invited to choose —
// a person, a product — and the card's job is to let you pick one.
//
// So: the name is set in the display face and is NOT a link, because the name is not the
// action. There is exactly ONE action, and the module supplies its words (`cta_label` →
// "Book Walter Bruneau"), because only the module knows the verb. The facets — regions,
// services, tags — sit between as quiet metadata: they are how you narrow, not what you read.
//
// The introduction is deliberately NOT on the card. It is what you want AFTER you have
// narrowed, and inline it competes with the twelve names either side of it. It moves behind
// an "i" — reduction by sequencing, not by deletion; nothing is lost.
//
// WHY A NATIVE POPOVER AND NOT THE React `Popover` PRIMITIVE. This page is server-rendered
// HTML, and mounting React into it has exactly one precedent whose own header calls it "the
// whole risk of this file". `Popover.module.scss` is already built on `:popover-open` — the
// primitive wraps the SAME platform feature — so `popovertarget` gives the identical gesture,
// top layer, Escape and light-dismiss, for ZERO JavaScript (BP-3) and no hydration surface.
// The React wrapper keeps earning its cost in the workbench, where its viewport-flipping
// matters inside split panes. One design language, the mechanism each surface can afford.
// A feed name is author-supplied, and it lands in an `id`/`popovertarget` pair. Reduce it to
// a conservative slug so a name with quotes or spaces cannot break the attribute or the
// association — the ids only need to be unique within the page, not readable.
//
// MOD-11 EXCEPTION (2026-08-18, AC-06): a Providers-typed item's "i" does NOT use this
// popover — see the `isProvider` branch in `openRecordFeedCard` below. The zero-JS case for
// the popover was always "the bio is already inline in the HTML, just hidden"; AC-06 asks for
// the untruncated bio in a real `SidePanel` (focus trap, scroll lock, Escape) to MATCH
// `ProviderSearch.tsx`'s own directory reveal, which the platform popover cannot give — so for
// this one item-type the trade this comment argues for is deliberately not taken.
export function slugifyForId(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "feed";
}

// MOD-11 (2026-08-18) — Fork 1's discriminator. `moduleKey` is the FeedBinding's own
// `module_key` (see renderFeedBlock's `moduleKey` opt) — null for rss/static feeds, and
// otherwise the vendored module that supplied these records ("providers", "ecommerce", …).
// A string constant, not an enum: core does not maintain a registry of module identities
// (ADR-0047's "core never names a module" rule already governs everything else module-shaped
// in this file) — this ONE check is the deliberate, documented exception MOD-11's Fork 1
// ratified, because the story's whole ask is that Providers' cards look different from every
// other module's, and there is no capability-flag abstraction that earns its cost for a
// single caller (Rule of Three — the same reasoning `capabilities` above skipped for one).
const PROVIDERS_MODULE_KEY = "providers";

// M10 (2026-09-08) — the SECOND module to need its own card shape, and the same
// one-constant exception (two callers is still short of the Rule of Three that would earn
// a `feedCard` seam on `ModuleEntry`; Cesar's call, recorded in ECOM-FRESH-M10). Ecom's
// records are PRODUCTS, and John's ruling is that the card carries a price, a link to the
// sellable page, AND an Add-to-cart control — see `productFeedCard` for the contract with
// the ecom module's client half.
const ECOM_MODULE_KEY = "ecom";

// The PRODUCT card (ECOM-FRESH-M10) — ONE product card, everywhere (John, 2026-09-08).
//
// The same shape the storefront index draws (`modules/ecom/…/ShopIndex.tsx`) and the cart line
// echoes: a SQUARE cover holding the WHOLE photo centred — `object-fit: contain`, so a portrait
// fits its height and a landscape its width, never a crop, never a focal point — then the name
// and the price on ONE centred line, then the action centred beneath. A product is recognisable
// wherever it appears because it is always the same card.
//
// TWO actions on one card, deliberately (John's ruling 2 — 2026-09-08): the cover + line go to
// the sellable page, the button adds to the cart. That departs from the open-record card's
// one-action rule for the one item type that genuinely has two next steps. ONE anchor wraps
// cover and line (one accessible link, nothing aria-hidden — the lesson `ShopIndex.tsx`
// records), and the button sits OUTSIDE it, so interactive content never nests in interactive
// content.
//
// THE CART CONTRACT. `.tlr-feed-product-buy` reproduces the sellable page's own buy wrapper
// verbatim — `data-tlr-line` + the `data-*` line fields `lineFromWrapper` reads, `hidden`
// until the ecom module's `cart-enhance.ts` reveals it (a cart cannot work without
// JavaScript, and a dead button is worse than none — its rule, PQ-5), and the same
// `data-tlr-cart-add` button its delegated click handler already answers. Core EMITS the
// markup; the module WIRES it; neither owns the other, so both sides say so. No second cart
// code path exists (PQ-4). The button's CLASS is core's (`tlr-feed-product-add`, painted in
// app.scss beside this card's other rules) rather than the module's `tlr-sellable__cta--add`:
// GUARD-01 checks every class core emits against core's compiled CSS and cannot see a
// module sheet, so a module class here would be flagged as unpainted — and rightly, since
// core must not depend on a stylesheet it does not ship. The values are the module control's
// (cart.scss), named there as the twin so the two cannot drift unnoticed.
//
// A sellable with options cannot be added blind, so its action is a link to the page
// ("Choose options" — the record's own words); a sold-out one gets no control and its note
// takes the action slot ("Out of stock" / "This event has passed", the page's words) so the
// name-and-price line stays exactly that. Every field is the record's, escaped on emit like
// every other feed value.
const PRODUCT_IMAGE_SIZES = `${MQ_MOBILE} 46vw, 200px`;

// Uncropped (`?w=`, no `ar=`) renditions: the square box + `contain` shows the whole photo, so
// no server-side crop may be applied first — a crop would throw away exactly the part `contain`
// is there to keep. Same no-cover treatment as `moduleImageTag` (never a broken <img>).
function productImageTag(item: FeedItemView, cls: string): string {
  const mediaId = openRecordAlias(item, "image_media_id").trim();
  if (mediaId) {
    const [w1, w2] = CROP_WIDTHS;
    const srcset = `${responsiveSrc(mediaId, w1)} ${w1}w, ${responsiveSrc(mediaId, w2)} ${w2}w`;
    return (
      `<img class="${cls}" src="${escapeHtml(responsiveSrc(mediaId, w1))}" ` +
      `srcset="${escapeHtml(srcset)}" sizes="${PRODUCT_IMAGE_SIZES}" alt="" loading="lazy">`
    );
  }
  const safeImg = safeHref(leadImageOf(item));
  return safeImg
    ? `<img class="${cls}" src="${escapeHtml(safeImg)}" alt="" loading="lazy">`
    : `<div class="${cls} tlr-feed-img-empty" aria-hidden="true"></div>`;
}

function openRecordFeedCard(
  item: FeedItemView,
  idSeed: string,
  moduleKey: string | null,
  scope?: string | null,
): string {
  // A module that owns its card renders it (ModuleEntry.feedCard — ecom's sellable card).
  // Core keeps the image pipeline and hands it over; the module never reaches into media-url.
  const ownCard = moduleKey ? moduleRegistry[moduleKey]?.feedCard : undefined;
  if (ownCard) return ownCard(item, (cls) => productImageTag(item, cls));
  const isProvider = moduleKey === PROVIDERS_MODULE_KEY;
  const titleHtml = escapeHtml(item.title ?? "");
  // AC-MOD11.01 — 4:5 for a Providers card (a portrait), the shared 4:3 box for everything
  // else (unchanged). `moduleImageTag` takes the class(es) as a single string and applies them
  // verbatim to every branch (image / no-cover placeholder), so one extra class here covers
  // both without touching the function.
  const imgTag = moduleImageTag(
    item,
    isProvider ? "tlr-feed-img tlr-feed-img--provider" : "tlr-feed-img",
  );

  // AC-MOD11.03 — no facet/tag row on a Providers card. Every other feed type is byte-for-byte
  // unchanged (facetRowHtml itself is untouched; this is the only call site skipping it).
  const facetRow = isProvider ? "" : facetRowHtml(item);

  const safeLink = safeHref(item.link ?? "") ?? "";
  const ctaLabel = openRecordAlias(item, "cta_label").trim();
  // An external booking URL opens in a new tab (the reader keeps the site); a site-relative
  // one does not, because it IS the site.
  const external = safeLink.startsWith("https://");
  const nameHtml = articleNameLink(item, moduleKey, safeLink);
  const cta = safeLink && !nameHtml
    ? `<a class="tlr-feed-cta" href="${escapeHtml(safeLink)}"` +
      (external ? ` target="_blank" rel="noopener noreferrer"` : "") +
      `>${escapeHtml(ctaLabel || item.title || "Open")}</a>`
    : "";

  const intro = openRecordAlias(item, "description").trim();
  let info = "";
  if (intro && isProvider) {
    // AC-MOD11.05/AC-MOD11.06 — a Providers card's "i" does not open the native popover at
    // all: it is a plain trigger button the Providers module's `pageEnhance` (a delegated
    // document click listener, `provider-feed-panel-enhance.ts`) opens a React `SidePanel`
    // for, mounting `ProviderDetailBody` — the SAME body component `ProviderSearch.tsx`'s own
    // directory reveal uses (ADR-0079-style module `pageEnhance` seam, not a new mount
    // mechanism — see MOD-11's carry-forward note for why core does not build this island
    // itself). `data-tlr-provider-panel` / `data-provider-slug` / `data-provider-name` are a
    // CONTRACT with that module file — core emits them, the module listens for them; neither
    // side owns the other, so both comments say so.
    //
    // `slug` — not carried by any other consumer of this record today — is what lets the
    // click resolve to a `fetchProvider(slug)` (existing `GET /{slug}`, no new endpoint) for
    // the untruncated bio + facets the card itself does not carry (AC-03 dropped them here).
    // A record with no slug (should not happen for a real provider) gets no info button at
    // all — an unusable trigger would be worse than none (PQ-5).
    //
    // `data-provider-scope` (John, 2026-08-19) — the SAME `opts.scope` string this call's
    // sibling branch (`openRecordRowCard`, below) already receives, now added to this
    // CONTRACT too. Without it the panel could not tell "opened from a service-scoped feed
    // that matches this provider's featured service" from "opened from an unscoped one" —
    // the sidepanel's own "Book with X" always fell back to the profile link even when the
    // card's own CTA (feeds.py's "THE LINK DECISION") was correctly using the featured one.
    // Omitted (not `""`) when there is no scope, so the module side can tell "no scope" from
    // "empty scope" without a second convention.
    const slug = openRecordAlias(item, "slug").trim();
    if (slug) {
      const aria = escapeHtml(
        `View full profile for ${item.title ?? "this provider"}`,
      );
      const scopeAttr = scope
        ? ` data-provider-scope="${escapeHtml(scope)}"`
        : "";
      info =
        `<button type="button" class="tlr-feed-info tlr-feed-info--provider" ` +
        `data-tlr-provider-panel data-provider-slug="${escapeHtml(slug)}" ` +
        `data-provider-name="${titleHtml}"${scopeAttr} aria-label="${aria}">` +
        `<span aria-hidden="true">i</span></button>`;
    }
  } else if (intro) {
    // The id must be unique per card on the page, and stable between server render and any
    // later re-render — so it is derived from the feed name + index, never from a counter or
    // anything random (both would differ across renders and break the association).
    const pid = `tlr-feed-intro-${idSeed}`;
    const aria = escapeHtml(`About ${item.title ?? "this item"}`);
    info =
      `<button type="button" class="tlr-feed-info" popovertarget="${pid}" aria-label="${aria}">` +
      `<span aria-hidden="true">i</span></button>` +
      `<div popover id="${pid}" class="tlr-feed-intro" role="note">` +
      `<p class="tlr-feed-intro-name">${titleHtml}</p>` +
      `<p class="tlr-feed-intro-body">${escapeHtml(intro)}</p></div>`;
  }

  // Carousel refinement pass (Nathan, 2026-08-19, John reviewing live against bih-28's real
  // data). Name moved BELOW the portrait (was beside it, AC-MOD11.02's original layout) and
  // the "i" moved off the name row to pin over the image itself — both now live inside
  // `.tlr-feed-provider-media`, a `position: relative` wrapper CSS anchors the button against.
  // The booking CTA is dropped from this card entirely: it stays intact in the side panel
  // (`ProviderDetailBody`, shared with the directory page's own reveal) and on the Providers
  // directory grid — this is carousel-only, matching what was actually asked. `cta` above is
  // still computed unconditionally (the non-provider branch below still needs it); simply not
  // referencing it here is what "removed" means for this one card shape.
  if (isProvider) {
    return (
      `<div class="tlr-feed-provider">` +
      `<div class="tlr-feed-provider-media">` +
      imgTag +
      info +
      `</div>` +
      `<div class="tlr-feed-provider-body">` +
      `<span class="tlr-feed-name tlr-feed-name--provider">${titleHtml}</span>` +
      `</div></div>`
    );
  }

  return (
    imgTag +
    `<div class="tlr-feed-head">${nameHtml || `<span class="tlr-feed-name">${titleHtml}</span>`}${info}</div>` +
    facetRow +
    cta
  );
}

// The ROW card — the open-record card laid on its side, for a feed placed in a panel
// (FEEDS-04). Same fields, same escaping, same one-action rule; only the axis changes.
//
// WHY A VARIANT AND NOT THE SAME CARD. A panel is 440px wide and scrolls vertically. The
// standing card is built for a horizontal scroller — portrait on top, name under it — and
// at panel width a column of those is mostly empty space with a face stranded in it. Turned
// on its side (portrait left, name and action right) the same information reads as a list
// you scan, which is what someone who opened a chooser is doing.
//
// WHY NO "i" POPOVER, and this one is load-bearing rather than taste. The enhancer does not
// MOVE a mount's children into the panel — it reads `el.innerHTML` and hides the original
// (`side-panel-enhance.ts`, the `display:none` original + the panel's copy). Both copies stay
// in the document. Any `id` inside a mount therefore exists TWICE, and `popovertarget`
// binds by id: the button in the panel would open the popover in the hidden copy, which is
// to say nothing would appear. Deriving a unique id per copy is possible and is the wrong
// fix — the standing card's own rationale says the introduction is what you want AFTER you
// have narrowed, and a panel IS the narrowing. So the row card carries no popover and needs
// no id at all, which makes the duplicate-id class of bug unreachable here by construction
// rather than avoided by care.
function openRecordRowCard(
  item: FeedItemView,
  moduleKey: string | null,
  scope?: string | null,
): string {
  const titleHtml = escapeHtml(item.title ?? "");
  const imgTag = moduleImageTag(item, "tlr-feed-row-img");

  // Capped at 3, leading with the scope's own chip (John, 2026-08-15): a panel is narrow
  // and a full facet list reads as noise next to the ONE reason a card is on it. The
  // standing scroller card (`openRecordFeedCard`) has room and keeps every value.
  const facetRow = facetRowHtml(item, { scope, maxChips: 3 });

  const safeLink = safeHref(item.link ?? "") ?? "";
  const ctaLabel = openRecordAlias(item, "cta_label").trim();
  const external = safeLink.startsWith("https://");
  // "Book" (John, 2026-08-15) — the row already names the person right next to it, so the
  // full "Book {name}" the standing card's `cta_label` supplies is repeating a fact this
  // line just stated. The full text moves to `aria-label` rather than disappearing: "Book"
  // is a literal prefix of it (WCAG 2.5.3 Label-in-Name), same posture the primary page's
  // "Book with {first name}" already takes with the provider's full name.
  const ariaLabel = escapeHtml(
    `${ctaLabel || item.title || "Open"}${external ? " (opens in a new tab)" : ""}`,
  );
  const nameHtml = articleNameLink(item, moduleKey, safeLink);
  const cta = safeLink && !nameHtml
    ? `<a class="tlr-feed-cta" href="${escapeHtml(safeLink)}" aria-label="${ariaLabel}"` +
      (external ? ` target="_blank" rel="noopener noreferrer"` : "") +
      `>Book</a>`
    : "";

  return (
    imgTag +
    `<div class="tlr-feed-row-body">` +
    // Name + CTA share one line (John, 2026-08-15: "put inline after name") — facets stay
    // their own row below, same order as before.
    `<div class="tlr-feed-row-head">${nameHtml || `<span class="tlr-feed-name">${titleHtml}</span>`}${cta}</div>` +
    facetRow +
    `</div>`
  );
}

// The panel placement's wrapper (FEEDS-04) — a trigger, and a mount point holding the rows.
//
// This emits the ALT-03 authoring contract verbatim (`data-tlr-opens` / `data-tlr-primitive`
// / `data-tlr-id` / `data-tlr-props`), which is the entire reason the feature costs a render
// branch instead of an ADR: `MOUNTABLE_PRIMITIVES` stays `["side-panel"]` because core is
// not learning a new primitive here — a block is learning to generate a mount point that the
// shipped contract already accepts. Nothing in primitive-mount* changes.
//
// Two properties fall out of that and are worth naming, because they are why this shape was
// chosen over a bespoke drawer:
//
//   - JS OFF, THE ROWS STILL RENDER. A <dialog> is display:none until showModal(), and the
//     enhancer is what hides the authored div — so with no JavaScript the mount is just a
//     <div> of rows on the page, every link live. The fallback is not a second code path we
//     maintain; it is the absence of one.
//   - THE TRIGGER IS A <button>. Orly's L-1 (a `data-tlr-opens` on an <a href> swallows
//     cmd-click, because the delegated handler checks neither modifier keys nor target)
//     cannot be reached from here, since we never emit a link trigger.
//
// `data-tlr-props` is JSON inside a SINGLE-quoted attribute. escapeHtml covers it: it
// escapes `'` (→ &#39;) and `&` first, so neither the author's title nor JSON's own quoting
// can terminate the attribute. That pairing — JSON.stringify then escapeHtml — is the one
// new string-building site in this change and has its own unit test.
// A BESPOKE feed's cards, in a panel (ADR-0085).
//
// `renderFeedPanel` already owns the trigger + mount contract; this adds only what a bespoke
// feed needs on top of it — its own section class, so `.tlr-reviews` / `.tlr-events` card
// styles still apply, and the STACK modifier that turns the rail off.
//
// NO HEADING, deliberately, and for the reason the generic path already gives: in a panel the
// heading is the panel's own title, and emitting the feed's headline too would say the same
// thing twice — once beside the button, once inside the drawer it opens.
export function bespokePanel(
  sectionClass: string,
  name: string,
  panel: { title: string; trigger_label: string; intro?: string | null },
  cards: string,
  // mountId (John, 2026-08-16) — see renderFeedPanel below for why this can no longer be
  // derived from `name` alone. Defaults to the old `slugifyForId(name)` behaviour for a
  // caller that has not been updated to pass a per-instance id.
  mountId: string = slugifyForId(name),
): string {
  return (
    `<section class="${sectionClass} tlr-feed-panel-host" data-feed="${escapeHtml(name)}"` +
    ` aria-label="${escapeHtml(panel.title || name)}">` +
    renderFeedPanel(mountId, panel, cards) +
    `</section>`
  );
}

// `id` MUST be unique per PANEL INSTANCE on the page, not per feed (John, 2026-08-16). It
// was `slugifyForId(feedName)` alone — fine for one panel per feed, and a real collision
// the moment an author places the SAME feed in two CTA Stay blocks (a supported, intended
// use — "wire up two instances using the same feed"): both the trigger's `data-tlr-opens`
// and the mount's `data-tlr-id` came out identical, and the primitive-mount system's
// existing duplicate-id safety net (ALT-03 AC-2.4: "a duplicate id resolves to the FIRST
// and reports the second") did exactly what it is FOR — the second instance never became
// a working dialog and its content sat inline, static, wherever the mount div landed in
// the document. That net is the right behaviour for a genuine accidental collision; it
// was never meant to be the expected path for two DELIBERATE, independent panels. Callers
// now pass a per-block id (the render loop's own index, which is already unique and
// stable for the page's lifetime) rather than relying on the feed name alone to be unique.
function renderFeedPanel(
  id: string,
  panel: { title: string; trigger_label: string; intro?: string | null },
  rows: string,
): string {
  const props = escapeHtml(JSON.stringify({ title: panel.title }));
  const intro = (panel.intro ?? "").trim();
  const introHtml = intro
    ? `<p class="tlr-feed-panel-intro">${escapeHtml(intro)}</p>`
    : "";
  return (
    `<button type="button" class="tlr-feed-trigger" data-tlr-opens="${escapeHtml(id)}">` +
    `${escapeHtml(panel.trigger_label)}</button>` +
    `<div data-tlr-primitive="side-panel" data-tlr-id="${escapeHtml(id)}" ` +
    `data-tlr-props='${props}'>` +
    introHtml +
    `<div class="tlr-feed-rows">${rows}</div>` +
    `</div>`
  );
}

function defaultFeedCard(item: FeedItemView): string {
  const titleHtml = escapeHtml(item.title ?? "");
  const safe = safeHref(item.link ?? "");
  // A feed item's link is EXTERNAL (a third-party source) → open it in a NEW tab so the reader
  // never loses the site, with rel=noopener/noreferrer (no window.opener handle, no referrer
  // leak). safeHref → null means the link failed closed → no anchor, title stays plain text.
  // The vetted href is ALSO escaped on emit so a hostile-shaped-but-accepted value cannot
  // break out of the href attribute boundary (the H7/H8 parity).
  // An unlinked title was emitted as a BARE TEXT NODE, which cannot be styled or spaced —
  // so a feed whose items have no link (the Providers module leaves `link` empty for a
  // provider with no booking URL) got a run-on of image against text. Same element, same
  // class hooks, link or not.
  const titleNode = safe
    ? `<a class="tlr-feed-link" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${titleHtml}</a>`
    : `<span class="tlr-feed-title">${titleHtml}</span>`;
  // The lead image is third-party → run it through the SAME safe-href allow-list (https
  // only) so an http/unsafe image URL fails closed (no mixed content, no odd schemes) and
  // is escaped on emit. Omitted entirely when absent or unsafe (honest empty, no broken img).
  const safeImg = safeHref(leadImageOf(item));
  // ALWAYS emit a media box, image or not. A card whose image is simply absent collapses
  // to its text and the row becomes a ragged mix of tall and short cards — which is what
  // "handles no image badly / sizes all wrong" looked like on screen. The placeholder holds
  // the identical 4:3 box, so every card in the scroller occupies the same geometry whether
  // or not its item has a picture. Same honest-fallback rung the album and blog cards use
  // for a coverless item, and the provider card uses for one of the 7-in-18 with no portrait.
  const imgTag = safeImg
    ? `<img class="tlr-feed-img" src="${escapeHtml(safeImg)}" alt="" loading="lazy">`
    : `<div class="tlr-feed-img tlr-feed-img-empty" aria-hidden="true"></div>`;
  // A VIDEO item plays INLINE (no navigating away) — the same click-to-load privacy posture as
  // the VideoBlock (nothing third-party at rest). Two sources:
  //   • a direct mp4 (item.video, https) → feed-video-enhance swaps in <video> on click (D-14),
  //     allowed by `media-src 'self' https:`; the item TITLE still links to the source article.
  //   • a YouTube link (item.link) → the SAME `.tlr-video-play[data-youtube-id]` facade the
  //     VideoBlock emits (renderVideo), so the EXISTING video-facade-enhance swaps in a
  //     youtube-nocookie iframe on click. This is why a YouTube RSS feed now plays in place
  //     instead of linking out. The id is extracted strictly and re-validated at play time.
  const safeVideo = safeHref(item.video ?? "");
  if (safeVideo) {
    const mediaNode =
      `<div class="tlr-feed-video">` +
      `<button type="button" class="tlr-feed-video-play" data-video-src="${escapeHtml(safeVideo)}"` +
      (safeImg ? ` data-poster="${escapeHtml(safeImg)}"` : "") +
      ` aria-label="${escapeHtml("Play video: " + (item.title || "video"))}">` +
      `${imgTag}<span class="tlr-feed-play" aria-hidden="true"></span></button></div>`;
    return `${mediaNode}${titleNode}<div class="tlr-feed-summary">${summaryHtmlOf(item)}</div>`;
  }
  const ytId = youtubeIdFromUrl(item.link ?? "");
  if (ytId) {
    // renderVideo carries the title inside the figure, so drop the separate title link to
    // avoid a duplicate; the summary still renders below.
    const mediaNode = renderVideo({
      youtube_id: ytId,
      title: item.title ?? null,
    });
    return `${mediaNode}<div class="tlr-feed-summary">${summaryHtmlOf(item)}</div>`;
  }
  return `${imgTag}${titleNode}<div class="tlr-feed-summary">${summaryHtmlOf(item)}</div>`;
}

// FEEDS-02c — a feed BLOCK. `opts.itemHtml` is the binding's per-feed composed template
// (author markup; the THIRD-PARTY field values it interpolates are still escaped/
// sanitized by renderItem — the same safety contract as the Code-mode loop). When unset,
// each item falls back to the built-in default card. `opts.count` caps the window for this
// placement. Items render in a horizontal scroller (the gallery approach, D-5); the
// binding's item_css is scoped + emitted by the caller (the media case).
// FEEDS-04 adds `placement`. `inline` is the default and its output is BYTE-IDENTICAL to
// what this function returned before — asserted in the unit tests, because every feed on
// every instance goes through here and "the panel work didn't touch inline" is a claim, not
// a given. `panel` swaps the horizontal scroller for a mount point holding row cards.
export function renderFeedBlock(
  name: string,
  data: FeedDataView,
  opts?: {
    itemHtml?: string | null;
    count?: number | null;
    useRecord?: boolean;
    placement?: "inline" | "panel" | null;
    panel?: {
      title: string;
      trigger_label: string;
      intro?: string | null;
    } | null;
    scope?: string | null;
    // mountId (John, 2026-08-16) — see renderFeedPanel for why this can no longer be
    // derived from `name` alone. Only meaningful with placement:"panel"; `inline` never
    // mounts anything and stays untouched by this (still byte-identical to before).
    mountId?: string;
    // moduleKey (MOD-11, 2026-08-18) — the FeedBinding's own `module_key` when this feed is
    // `kind: "module"`, null otherwise (rss/static). This is the discriminator MOD-11's Fork 1
    // resolved on: the BINDING already carries which module supplied the records — reused here
    // rather than adding a new per-record field, so a static or rss feed's records are
    // completely unaffected. Only read by the non-panel open-record card (openRecordFeedCard);
    // the panel/row card (openRecordRowCard) does not brand by module — out of MOD-11's scope,
    // whose ACs name `openRecordFeedCard()` specifically.
    moduleKey?: string | null;
    // BACKLOG-0159 — the region's ACCESSIBLE NAME. A <section> with none is not a landmark,
    // so an AT user's landmark list never had the feed and its scroll buttons had nothing to
    // belong to. `labelledBy` names the rendered title's id (the inline titled case); `label`
    // is the display name otherwise (the feed's title, else its name).
    labelledBy?: string | null;
    label?: string | null;
  },
): string {
  const all = Array.isArray(data.items) ? data.items : [];
  const limit = opts?.count ?? all.length;
  const items = all.slice(0, Math.max(0, limit));
  const itemHtml = (opts?.itemHtml ?? "").trim();
  // Custom/module feeds interpolate the item template against the record's OWN keys
  // (renderRecord, all-escaped); rss feeds use the fixed RSS field set (renderItem,
  // which also carries the sanitized-html raw path). See the call site.
  // `it` is a FeedItemView (data.items). renderRecord treats an item as a bag of its
  // own keys (it escapes every value); renderItem takes the typed view. FEEDS-02c left
  // renderOne typed Record<string,unknown> while the mapped item is a FeedItemView
  // (no index signature) → TS2345. Surfaced by the react typecheck CI gate (ADR react-ci).
  const renderOne = (it: FeedItemView) =>
    opts?.useRecord
      ? renderRecord(itemHtml, it as unknown as Record<string, unknown>)
      : renderItem(itemHtml, it);
  // Which DEFAULT card, when the author has composed no template: an open record gets the
  // choose-a-thing composition, RSS keeps the read-an-article one. Keyed on the same
  // `useRecord` flag that already picks the renderer, so the two can never disagree about
  // what kind of item this is.
  // A panel placement keeps the author's composed template if there is one — the choice of
  // CONTAINER is not a licence to override the author's choice of CARD — and otherwise uses
  // the row variant of whichever default this feed kind gets.
  const inPanel = opts?.placement === "panel" && !!opts?.panel;
  // Falls back to the old feed-name-only id for an `inline` placement's item cards (no
  // mount, no collision risk — untouched) and for any panel caller that has not been
  // updated to pass its own `mountId` (BACKLOG-still-safe, just not disambiguated).
  const mountId = opts?.mountId ?? slugifyForId(name);
  const cards = items.length
    ? items
        .map((it, i) => {
          const body = itemHtml
            ? renderOne(it)
            : opts?.useRecord
              ? inPanel
                ? openRecordRowCard(it, opts?.moduleKey ?? null, opts?.scope)
                : openRecordFeedCard(
                    it,
                    `${slugifyForId(name)}-${i}`,
                    opts?.moduleKey ?? null,
                    opts?.scope,
                  )
              : defaultFeedCard(it);
          return `<div class="${inPanel ? "tlr-feed-row" : "tlr-feed-card"}">${body}</div>`;
        })
        .join("")
    : `<div class="tlr-feed-empty">No items yet.</div>`;
  // Carousel refinement (Nathan, 2026-08-19) — extra breathing room between provider cards
  // specifically (John: "too overwhelming" at the base `$tlr-space-4` gap every feed type
  // shares). Modifier class, not a change to `.tlr-feed-scroll` itself, so every other feed
  // type's spacing is untouched — same moduleKey discriminator as the card shape above.
  // The product rail's column is narrower still (John, 2026-09-08: "make the cards smaller in
  // the post rail") — the same modifier mechanism, one more key.
  const trackClass =
    opts?.moduleKey === PROVIDERS_MODULE_KEY
      ? "tlr-feed-scroll tlr-feed-scroll--provider"
      : opts?.moduleKey === ECOM_MODULE_KEY
        ? "tlr-feed-scroll tlr-feed-scroll--product"
        : "tlr-feed-scroll";
  const inner = inPanel
    ? renderFeedPanel(mountId, opts!.panel!, cards)
    : sliderShell(
        trackClass,
        cards,
        "Scroll to previous items",
        "Scroll to more items",
      );
  const naming = opts?.labelledBy
    ? ` aria-labelledby="${escapeHtml(opts.labelledBy)}"`
    : ` aria-label="${escapeHtml((opts?.label ?? "").trim() || opts?.panel?.title || name)}"`;
  return `<section class="tlr-feed" data-feed="${escapeHtml(name)}"${naming}>${inner}</section>`;
}
