import { lazy } from "react";
// Ecom module frontend entry (ECOM-FRESH-M2c, ADR-0058 / ADR-0046 / ADR-0029). The scaffold
// injects a static import of `ecomModule` into the core app/modules/index.ts registry.
//
// `Component` is the /shop storefront index (server-rendered sellable cards). `pageBody`
// renders a sellable page's body through the ADR-0046 §1 seam. `pageJsonLd` contributes the
// Product/Offer node through the ADR-0041/0046 seam — async, because a sellable's price and
// availability live in `sellable_ext` and must be fetched (M2b's read).
//
// The three AUTHORING declarations at the bottom (`editorTab`, `itemEditor`, `Editor` +
// `adminLabel`) are M2d, and they are DECLARATIONS rather than construction: every seam
// already existed, is dispatched generically by core, and is declared by Blog today. The
// type's own docstrings use "commerce" and "Product" as their worked examples — Ecom is the
// module ADR-0047 §4/§7 was written for.
import type {
  ModuleEditorTab,
  ModuleEntry,
  ModulePageRenderContext,
  ModulePageView,
  ModuleServerContext,
} from "../types";
import { ShopIndex } from "./ShopIndex";
import { shopPageHref } from "./ecom-index";
import { renderSellableCard, sellableCardFromFeedItem } from "./sellable-card";
import {
  ECOM_PILLAR_SLUG,
  fetchSellable,
  fetchStorefront,
  type SellableRead,
  type StorefrontRead,
} from "./ecom-api";
import { buildSellableBody } from "./sellable-body";
import { sellableNodes, type OfferPolicy } from "./sellable-jsonld";
import "./sellable.scss";
import "./cart.scss";

// ── module admin surfaces: LAZY (BACKLOG-0132) ───────────────────────────────────────────
// This entry is imported by core's module registry, which every route imports (ADR-0029) and
// which is a `manualChunks` branch — so anything reachable STATICALLY from here lands in the
// chunk every public page downloads. Measured on a three-module instance before this change:
// 91 KB of module code and 48 KB of workbench-only primitives on a brochure page, growing with
// each module a client buys. `lazy()` returns a value assignable to `ComponentType`, so the
// ModuleEntry contract is unchanged; core renders these behind `AdminSurface`'s Suspense
// boundary. The PUBLIC fields (`Component`, `pageBody`, `pageJsonLd`, `pageEnhance`,
// `indexData`, `feedCard`) stay STATIC — the registry must resolve a module synchronously
// during SSR, which is the part ADR-0093 has not settled.
//
// The tab OBJECTS are rebuilt here rather than imported, because importing the object would
// import the file that defines it and defeat the whole point. Their `claims` predicates need
// only `ECOM_PILLAR_SLUG`, which the public half already imports.
const claimsPillar: ModuleEditorTab["claims"] = (page) =>
  page.pageMode === "module" && page.slug === ECOM_PILLAR_SLUG;

// Lazy like CommerceTab: the fold editor carries the Section prose tool, which the public
// bundle must never pay for (the module's public weight guard).
const SellableFold = lazy(() =>
  import("./SellableFold").then((m) => ({ default: m.SellableFold })),
);
const CommerceTab = lazy(() =>
  import("./CommerceTab").then((m) => ({ default: m.CommerceTab })),
);
const CouponsTab = lazy(() =>
  import("./ShopTabs").then((m) => ({ default: m.CouponsTab })),
);
const ShippingTaxTab = lazy(() =>
  import("./ShopTabs").then((m) => ({ default: m.ShippingTaxTab })),
);
const OrdersTab = lazy(() =>
  import("./ShopTabs").then((m) => ({ default: m.OrdersTab })),
);
// BACKLOG-0283d — Shop analytics, lazy: its code and the Trend load only when the tab opens.
const AnalyticsTab = lazy(() =>
  import("./ShopAnalytics").then((m) => ({ default: m.ShopAnalytics })),
);
const SellableAdmin = lazy(() =>
  import("./SellableAdmin").then((m) => ({ default: m.SellableAdmin })),
);
const OrdersAdmin = lazy(() =>
  import("./OrdersAdmin").then((m) => ({ default: m.OrdersAdmin })),
);
const PaymentScriptsReport = lazy(() =>
  import("./PaymentScriptsReport").then((m) => ({
    default: m.PaymentScriptsReport,
  })),
);

const commerceEditorTab: ModuleEditorTab = {
  id: "commerce",
  label: "Commerce",
  claims: (page) => page.parentSlug === ECOM_PILLAR_SLUG,
  Component: CommerceTab,
};

const shopPillarTabs: ModuleEditorTab[] = [
  {
    id: "coupons",
    label: "Coupons",
    claims: claimsPillar,
    Component: CouponsTab,
  },
  {
    id: "shipping-tax",
    label: "Shipping & Tax",
    claims: claimsPillar,
    Component: ShippingTaxTab,
  },
  { id: "orders", label: "Orders", claims: claimsPillar, Component: OrdersTab },
  // The fifth slot, Page's until BACKLOG-0283a moved it to the header (John, 2026-09-30).
  { id: "analytics", label: "Analytics", claims: claimsPillar, Component: AnalyticsTab },
];

// ONE `sellable_ext` read per SSR render, even though TWO seams need it (pageBody for the
// offer rail, pageJsonLd for the Offer node). Core builds ONE render context per page render
// and passes that same object to both seams (ADR-0046 §2), so the context's identity IS the
// render's identity — the in-flight read is memoized against it. A WeakMap, so the entry dies
// with the render: nothing is cached across requests, because a stale price would be exactly
// the parity break this whole design defends against.
const sellableReadForRender = new WeakMap<
  object,
  { pageId: string; read: Promise<SellableRead | null> }
>();

function readSellableOnce(
  ctx: ModuleServerContext,
  pageId: string,
): Promise<SellableRead | null> {
  // The pageId is re-checked, not assumed. A context is per-page today; if that ever stopped
  // being true, a memo keyed on the context alone would silently serve one sellable's price on
  // another sellable's page — the worst available failure for this particular field.
  const hit = sellableReadForRender.get(ctx);
  if (hit && hit.pageId === pageId) return hit.read;
  const read = fetchSellable(ctx.apiFetch, pageId);
  sellableReadForRender.set(ctx, { pageId, read });
  return read;
}

// The shop's storefront read, once per render for the same reason as the sellable read: the
// body seam renders the trust strip from it and the JSON-LD seam states shipping and returns
// from it (BACKLOG-0220). One read keeps the two from disagreeing within a render.
const storefrontForRender = new WeakMap<object, Promise<StorefrontRead | null>>();

function readStorefrontOnce(ctx: ModuleServerContext): Promise<StorefrontRead | null> {
  const hit = storefrontForRender.get(ctx);
  if (hit) return hit;
  const read = fetchStorefront(ctx.apiFetch);
  storefrontForRender.set(ctx, read);
  return read;
}

/** The storefront read as the JSON-LD builder takes it — the shop's words, renamed. */
function offerPolicy(storefront: StorefrontRead | null): OfferPolicy | null {
  if (!storefront) return null;
  return {
    oneItemShippingCents: storefront.one_item_shipping_cents ?? null,
    freeOverCents: storefront.free_over_cents ?? null,
    bands: (storefront.shipping_bands ?? []).map((b) => ({
      minItems: b.min_items,
      maxItems: b.max_items,
      cents: b.cents,
    })),
    shipsToCountry: storefront.ships_to_country ?? null,
    returnCategory: storefront.return_policy_category ?? null,
    returnDays: storefront.return_days ?? null,
    returnsPath: storefront.returns_path ?? null,
  };
}

/**
 * ADR-0041/0046 seam — the ecom module CLAIMS a page iff it is a child of the /shop pillar,
 * then fetches its commerce extension and emits the Product/Offer node(s). A child of /shop
 * with no `sellable_ext` row makes the read null → `[]` (emit nothing). Any other page
 * (top-level, another pillar's child, /shop itself) is not ours → `[]`.
 */
async function ecomPageJsonLd(
  page: ModulePageView,
  ctx: ModuleServerContext,
): Promise<object[]> {
  if (page.parentSlug !== ECOM_PILLAR_SLUG) return [];
  // Structured data describes what is PUBLISHED — and this gate must be EXPLICIT.
  //
  // It would be tempting to rely on the read 404ing for a draft, and that is exactly the trap:
  // routing the read through `ctx.apiFetch` (PQ-23) deliberately makes a draft READABLE on an
  // authenticated preview render, so the implicit gate silently stops holding and the module
  // starts emitting Product/Offer for unpublished sellables. Preview renders are authenticated
  // and uncached so nothing leaks publicly — but a preview is not a publication, and emitting
  // here would describe a price and availability no visitor can act on.
  if (page.status !== "published") return [];
  const read = await readSellableOnce(ctx, page.id);
  if (!read) return [];
  return sellableNodes({
    pillarSlug: ECOM_PILLAR_SLUG,
    sellableSlug: page.slug,
    title: page.title,
    description: page.metaDescription,
    read,
    siteName: ctx.siteName,
    siteDomain: ctx.siteDomain,
    // ECOM-REV-01 §6 — the page's displayed reviews, nested under the Product. Core built
    // them (its one Review emitter) and withheld them from the standalone list because this
    // module declared the page a review target; placing them is the other half of that.
    reviews: ctx.pageReviews,
    coverMediaId: page.thumbnailMediaId,
    // BACKLOG-0220 — shipping and returns, from the shop's own settings. A failed read states
    // nothing, the same as an unset setting.
    shopPolicy: offerPolicy(await readStorefrontOnce(ctx)),
  });
}

/**
 * ADR-0046 §1 seam — the ecom module OWNS the body of its sellable pages. Same claim predicate
 * as the JSON-LD half (a child of /shop) and the same single read: a page we do not own, or one
 * with no `sellable_ext` row yet (a fresh child of /shop before the Commerce tab is filled),
 * returns `null` and core renders the page normally. Only a real sellable substitutes the
 * offer-rail body.
 *
 * Unlike the JSON-LD half there is NO published gate here, and that asymmetry is deliberate: a
 * draft sellable SHOULD render its commerce body in the editor preview — that is the whole
 * point of routing the read through `ctx.apiFetch`. What a draft must not do is emit structured
 * data. Describing a page to a crawler and showing it to its own author are different acts.
 *
 * The ONE `ctx.raw()` call below wraps a string CORE just rendered and already escaped (the
 * authored block body — slot ownership stays core's, ADR-0046 §1). Every `sellable_ext` value
 * goes through `ctx.html` inside `buildSellableBody`; nothing in this module hand-builds a
 * string from extension data.
 */
async function ecomPageBody(
  page: ModulePageView,
  ctx: ModulePageRenderContext,
): Promise<string | null> {
  if (page.parentSlug !== ECOM_PILLAR_SLUG) return null;
  const read = await readSellableOnce(ctx, page.id);
  if (!read) return null;
  // The shop's strip (BACKLOG-0195) — one public read per render; a failed read renders no
  // strip rather than no page.
  const storefront = await readStorefrontOnce(ctx);
  return buildSellableBody({
    html: ctx.html,
    read,
    trustStrip: storefront?.trust_strip ?? [],
    trustStripMark: storefront?.trust_strip_mark_url ?? null,
    siteIconMark: ctx.siteIconMark,
    blocksHtml: ctx.raw(ctx.renderedBlocks),
    siteTimezone: ctx.siteTimezone,
    // The cart line's cached display data (M3a). A sellable IS a page, so its name and its
    // link come from the page view — not from `sellable_ext`, which knows about money and
    // stock and nothing about what the thing is called.
    title: page.title,
    slug: page.slug,
    // The cover, cached onto the cart line so the drawer can show it beside the name
    // (John, 2026-08-03). The RESOLVED cover (thumbnail → hero → gallery → block), the same
    // one the shop card carries as `image_media_id` — so the line looks the same whichever
    // door the buyer came through (John, 2026-09-20: "every product should have thumbnail").
    thumbMediaId: page.cardMediaId,
    // The gallery the AUTHOR CHOSE, rendered by core and placed by us in the ADR-0044
    // product template's image slot (ECOM-GAL-01).
    //
    // This used to be "the page's first gallery that the author had NOT placed in the body",
    // which made the fold a function of an omission: placing a gallery in Content — the
    // explicit, visible act — silently removed it from the fold. The system accepted the
    // action, reported success, and rendered the opposite of the intent (PQ-5). Now the
    // choice is stored, and placement, content mode and binding ORDER affect nothing.
    //
    // `renderGallery` returns null for an unknown or empty binding, so a stale name (a
    // gallery renamed or deleted after it was chosen) falls through the ladder to the cover
    // on its own rather than rendering an empty slot.
    //
    // UNCROPPED: a product's picture is never cropped (John, 2026-09-08; v1.1.6 B-1, John
    // 2026-11-24: "Product stays uncropped"). Core's default gallery serves the `ar=4x3` crop
    // since 0509; the fold asks for the whole photo, and sellable.scss boxes it square.
    galleryHtml: read.gallery_name
      ? ctx.renderGallery(read.gallery_name, { uncropped: true })
      : null,
    // The PITCH — the author's own fold copy (v0.9.83 item 2), rendered by core from the
    // nodes this module stores. Null when none is written; the fold then holds the picture,
    // the price and the controls, and every authored Section renders below in order. (Until
    // 2026-09-20 this was ECOM-PDP-01's split of the page's lead Section — one authored
    // block in two display places, under a budget the author could not see.)
    pitchHtml: ctx.renderProse(read.pitch),
  });
}

// ADR-0029 `pageEnhance` seam — the ecom module's CLIENT half lives in `public-enhance.ts`
// (React-free), which the scaffold registers in core's `app/modules/public-enhance.ts` list;
// the public bootstrap runs it on every public document (ADR-0093). Not a registry field.
export const ecomModule: ModuleEntry = {
  // The product card, once: the feed rail's card is the same primitive the storefront grid
  // draws (`sellable-card.ts`). Core hands the record and its image pipeline; we hand back HTML.
  feedCard: (item, imageTag) =>
    renderSellableCard(
      sellableCardFromFeedItem(
        item,
        imageTag("tlr-feed-img tlr-feed-img--product"),
      ),
    ),
  // The storefront's column (John, 2026-09-08: "products 4 items across in wider screen
  // views — adjust the main column width as necessary"). Four 250px cards and three 20px
  // gaps; the same `pageWidth` seam Providers uses (→ `--tlr-page-max` on the column). The
  // pillar's own authored copy stays at the reading measure — core caps text-only Sections
  // inside a module column (`.tlr-page-column--module`).
  pageWidth: 1060,
  // BACKLOG-0448 — twenty a page: core fetches one window from the module's `/index` (BLOG-09's
  // seam) instead of projecting every published child; the mount draws the pager and owns the
  // canonical, so page 2 is its own page with rel prev/next.
  windowedIndex: true,
  ownsCanonical: true,
  // og:url names the page the canonical names (page 2 is `/shop?page=2`), from the page served.
  indexView: ({ pageSlug, page }) => ({ canonicalPath: shopPageHref(pageSlug, page) }),
  Component: ShopIndex,
  pageBody: ecomPageBody,
  // ECOM-REV-01 — a sellable is what a visitor reviews. The SAME pillar predicate every ecom
  // surface claims by, so a page this module does not own never gets the link.
  reviewTarget: (view) => view.parentSlug === ECOM_PILLAR_SLUG,
  pageJsonLd: ecomPageJsonLd,
  // ── M2d, the authoring surfaces ─────────────────────────────────────────────────
  // ADR-0046 §3 — the Commerce tab on a SELLABLE's own page editor. Core appends it when
  // `claims(page)` is true and mounts it through the generic `x/:tab` route; core learns
  // no module name. This is the "a sellable IS a page, so edit its price where you edit
  // its title" half.
  editorTab: commerceEditorTab,
  // The shop pillar's own tabs — Coupons · Shipping & Tax · Orders — between the Sellables
  // console and Page (John, 2026-09-09). See ShopTabs.tsx.
  editorTabs: shopPillarTabs,
  // ECOM-GAL-01 — tell core's editor which of the page's galleries THIS module renders, so
  // its two "On this page" filters (Images, Galleries) count the chosen product gallery.
  // Core cannot work this out: the choice lives in `sellable_ext`, which core does not read
  // and must not learn to (ADR-0046). Without it, an author would choose a product's gallery
  // here and then fail to find it under "On this page" one tab away — the same lie this
  // story removed from the render path.
  //
  // Claims the pillar predicate like every other ecom surface, so a page this module does
  // not own costs one comparison and no request.
  placedGalleryNames: async (page, ctx) => {
    if (page.parentSlug !== ECOM_PILLAR_SLUG) return [];
    const read = await fetchSellable(ctx.apiFetch, page.id);
    return read?.gallery_name ? [read.gallery_name] : [];
  },
  // ADR-0047 §4/§6 — the "Page" tab becomes the item's own noun, and the tab set is
  // calibrated. Feeds is dropped — a sellable syndicates nothing. The SELLABLE tab leads
  // (John, 2026-09-20: "make that tab first, before content") — it holds the fold band, the
  // cover and the pitch, which is what a product IS before its long-form content; blog keeps
  // Content first. Core's own `editorTab` (Commerce) is appended separately and need not be
  // listed here. Declaring this is what makes the editor item-shaped with zero core change.
  //
  // The noun is "Sellable", not "Product" (John, 2026-08-03). A product is one of the
  // THREE facets this module sells — physical good, service, event (ADR-0058) — so calling
  // every item a Product mislabels two of them: a night with the band is not a product, and
  // neither is event planning. `sellable` is the word the model, the API and the console
  // already use; this is the last surface that said something else. One string: the noun
  // drives the tab label and every "<noun> Title / subtitle / meta description" in the
  // editor, so the whole UI changes with it.
  itemEditor: { noun: "Sellable", coreTabs: ["page", "content", "images"] },
  // The fold band on the Sellable tab (v0.9.83 item 2): the pitch, beside core's cover
  // control — the words next to the picture on the public page, authored next to the
  // picture in the editor.
  ItemFold: SellableFold,
  // ADR-0047 — the Shop console on the /shop pillar: the CATALOGUE-scale half, where
  // "what is out of stock or unpriced" is one screen instead of forty page-visits.
  Editor: SellableAdmin,
  adminLabel: "Sellables",
  // ── M6b, the SITE-level surfaces ────────────────────────────────────────────────
  // Ecom declared no `SiteConfig` until now, and the Commerce tab exists for site-level
  // configuration — which the payment surface genuinely is, and which has had no UI at all
  // The configuration surfaces used to be the top-level Commerce tab (`SiteConfig`, retired
  // 2026-09-09); they are the pillar's own tabs now (`editorTabs`). The two deeper views stay
  // mounted at /workbench/commerce/ecom/<view> as ALIASES — the merchant-notification email
  // used to deep-link `?order=` there — while the tabs are the way in.
  siteConfigViews: {
    "payment-scripts": PaymentScriptsReport,
    orders: OrdersAdmin,
  },
  // ecom09 — ONE public read per storefront render so every card carries its price in the
  // SSR HTML (price parity, ADR-0044 §6; Madi's Finding-B). Published-only on the server, so
  // a draft's price never reaches the index. `apiUrl` rather than `apiFetch` because this read
  // is PUBLIC by intent — the same list an anonymous crawler gets.
  indexData: async (ctx) => {
    const res = await fetch(`${ctx.apiUrl}/api/modules/ecom/sellables`);
    if (!res.ok) return undefined;
    return (await res.json()) as unknown;
  },
  // Read-only identity shown on the module page's Page tab — to the shop's OWNER, so it is
  // in their words, not module.json's architecture (Jony, 0011 #11).
  title: "Ecommerce",
  summary:
    "Your storefront. Each thing you sell is its own page: a service, a product, or an event.",
};
