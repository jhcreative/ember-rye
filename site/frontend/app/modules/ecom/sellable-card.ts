// sellable-card.ts — THE product card, once (John, 2026-09-14: "that card should be an ecom
// module primitive that we reuse everywhere we reflect a list of products").
//
// Before this file there were two product cards that had drifted apart: core's feed product
// card (a server-rendered string in render-page.server.ts, born with M10) and the storefront's
// React card (ShopIndex.tsx + a CSS module). Four typographic treatments of a product name were
// measured on one instance in one afternoon. This is the one card; both surfaces call it.
//
// React-free on purpose (ADR-0093 / PERF-04): a string renderer runs identically inside core's
// SSR feed pipeline and inside the storefront's SSR grid, and a brochure document that lists
// products ships no React for them. The markup is the feed card's — `tlr-feed-product*` — so the
// stylesheet that already styles it (core app.scss, the M10 block) keeps styling it unchanged;
// moving those rules into the module is a follow-up, not a prerequisite (Rule of Three: the
// classes are the contract, and they are already in three places).
//
// The card knows NOTHING about where its data came from. Two adapters below map the two shapes
// the module already has — a feed record (`FeedItemView`, open keys) and a storefront list item
// (`SellableListItem`, typed) — onto `SellableCardData`. Add a third surface, add an adapter;
// the card does not change.
import { escapeHtml } from "../../lib/html-escape";
import { renderRatingLine } from "../../lib/feed-reviews";
import { safeHref } from "../../lib/section-render";
import type { FeedItemView } from "../../lib/feed-template";
import type { SellableListItem } from "./ecom-api";

export interface SellableCardData {
  title: string;
  /** The sellable page, already href-safe; null → the card is not a link. */
  href: string | null;
  /** The cover, as markup. The CALLER owns the image pipeline (a feed record's media id and
   *  the 1:1 product box; the storefront's 4:5 focal crop with its typographic fallback) —
   *  the card does not second-guess it. Must be safe HTML. */
  imageHtml: string;
  priceDisplay: string;
  fromPrice: boolean;
  /** The rating of the reviews the sellable's own page places (backend `reviews_rating_by_page`);
   *  null → no stars, never "0 reviews". */
  rating: { average: number; count: number } | null;
  availability: string;
  /** The page's own sentence for a not-in-stock state; empty when healthy (quiet). */
  availabilityNote: string;
  hasVariants: boolean;
  ctaLabel: string;
  /** An event's moment in the site's clock; null for goods and services. */
  when: { display: string; machine: string; unzoned: boolean } | null;
  /** The cart line the page's own buy wrapper carries — `cart-enhance.ts` reads these
   *  (`data-tlr-line`); null when the record cannot be added blind (variants, or incomplete). */
  buy: {
    sellableId: string;
    slug: string;
    kind: string;
    priceCents: string;
    maxQty: string;
    thumb: string;
  } | null;
}

/** The one product card. Two lines under the cover — the NAME, bold, sized to hold one line;
 *  then one balanced META line: price · the review primitive's stars · "N reviews" — then the
 *  action: Add to cart (the page's own buy wrapper, revealed by cart-enhance), "Choose options"
 *  for a variant sellable, or the availability note. Everything centred under the image. */
export function renderSellableCard(d: SellableCardData): string {
  const titleHtml = escapeHtml(d.title);
  const linkOpen = d.href
    ? `<a class="tlr-feed-product-link" href="${escapeHtml(d.href)}">`
    : `<div class="tlr-feed-product-link">`;
  const linkClose = d.href ? "</a>" : "</div>";

  const price = d.priceDisplay
    ? `<span class="tlr-feed-product-price">${d.fromPrice ? "from " : ""}${escapeHtml(d.priceDisplay)}</span>`
    : "";
  const rating = d.rating ? renderRatingLine(d.rating.average, d.rating.count) : "";
  const line =
    `<span class="tlr-feed-product-line">` +
    `<span class="tlr-feed-name tlr-feed-name--product">${titleHtml}</span>` +
    `</span>` +
    (price || rating ? `<span class="tlr-feed-product-meta">${price}${rating}</span>` : "");

  const whenHtml = d.when
    ? `<p class="tlr-feed-product-when"><time datetime="${escapeHtml(d.when.machine)}">${escapeHtml(d.when.display)}</time>` +
      (d.when.unzoned ? ` <span class="tlr-feed-product-note">(UTC)</span>` : "") +
      `</p>`
    : "";

  const inStock = d.availability === "InStock";
  let action = "";
  if (inStock && d.hasVariants) {
    if (d.href) {
      action = `<a class="tlr-feed-cta" href="${escapeHtml(d.href)}">${escapeHtml(d.ctaLabel || "Choose options")}</a>`;
    }
  } else if (inStock && d.buy) {
    const b = d.buy;
    action =
      `<div class="tlr-feed-product-buy" hidden data-tlr-line data-variants="" ` +
      `data-page-id="${escapeHtml(b.sellableId)}" ` +
      `data-slug="${escapeHtml(b.slug)}" ` +
      `data-title="${titleHtml}" data-kind="${escapeHtml(b.kind)}" ` +
      `data-price-cents="${escapeHtml(b.priceCents)}" ` +
      `data-price-display="${escapeHtml(d.priceDisplay)}" ` +
      `data-max-qty="${escapeHtml(b.maxQty)}" data-thumb="${escapeHtml(b.thumb)}">` +
      `<button type="button" class="tlr-feed-product-add" data-tlr-cart-add>` +
      `${escapeHtml(d.ctaLabel || "Add to cart")}</button></div>`;
  } else if (!inStock && d.availabilityNote) {
    action = `<span class="tlr-feed-product-note">${escapeHtml(d.availabilityNote)}</span>`;
  }

  return (
    `<div class="tlr-feed-product">` +
    linkOpen +
    d.imageHtml +
    line +
    linkClose +
    whenHtml +
    `<div class="tlr-feed-product-action">${action}</div>` +
    `</div>`
  );
}

// ── adapters ─────────────────────────────────────────────────────────────────────────────

function open(item: FeedItemView, key: string): string {
  const v = (item as unknown as Record<string, unknown>)[key];
  return v == null ? "" : String(v);
}

function ratingOf(avg: string | number | null | undefined, count: string | number | null | undefined) {
  const a = typeof avg === "number" ? avg : Number.parseFloat(String(avg ?? ""));
  const c = typeof count === "number" ? count : Number.parseInt(String(count ?? ""), 10);
  return Number.isNaN(a) || Number.isNaN(c) || c <= 0 ? null : { average: a, count: c };
}

/** A feed record (the ecom `products`/`services`/`events`/`tagged` feeds, open keys per
 *  ADR-0084) → card data. `imageHtml` is the caller's: core's feed pipeline owns the 1:1
 *  product image tag and its srcset. */
export function sellableCardFromFeedItem(item: FeedItemView, imageHtml: string): SellableCardData {
  const priceCents = open(item, "price_cents").trim();
  const sellableId = open(item, "sellable_id").trim();
  const kind = open(item, "sellable_kind").trim();
  const when = open(item, "starts_at_display").trim();
  // Only a record that carries a complete line can be added blind — a button the cart could
  // not act on would be the dead control the reveal rule exists to prevent.
  const complete = Boolean(sellableId && kind && /^\d+$/.test(priceCents));
  return {
    title: item.title ?? "",
    href: safeHref(item.link ?? ""),
    imageHtml,
    priceDisplay: open(item, "price_display").trim(),
    fromPrice: open(item, "from_price") === "true",
    rating: ratingOf(open(item, "rating_average"), open(item, "rating_count")),
    availability: open(item, "availability").trim(),
    availabilityNote: open(item, "availability_display").trim(),
    hasVariants: open(item, "has_variants") === "true",
    ctaLabel: open(item, "cta_label").trim(),
    when: when
      ? { display: when, machine: open(item, "starts_at").trim(), unzoned: open(item, "starts_at_unzoned") === "true" }
      : null,
    buy: complete
      ? {
          sellableId,
          slug: open(item, "slug").trim(),
          kind,
          priceCents,
          maxQty: open(item, "max_qty").trim(),
          thumb: open(item, "image_media_id").trim(),
        }
      : null,
  };
}

/** A storefront list item (`GET /api/modules/ecom/sellables`, typed) plus the child page it
 *  prices → card data. `imageHtml` is the storefront's 4:5 focal cover (or its typographic
 *  fallback), `thumb` the media id the cart drawer shows. */
export function sellableCardFromListItem(
  priced: SellableListItem,
  page: { title: string; href: string; thumb: string | null },
  imageHtml: string,
): SellableCardData {
  return {
    title: page.title,
    href: safeHref(page.href),
    imageHtml,
    priceDisplay: priced.price_display,
    fromPrice: priced.from_price,
    rating: ratingOf(priced.rating_average, priced.rating_count),
    availability: priced.availability,
    availabilityNote: priced.availability_display ?? "",
    hasVariants: priced.has_variants,
    ctaLabel: priced.has_variants ? "Choose options" : "Add to cart",
    // BACKLOG-0557 (SH1): an event's card says when, under its name ("Fri Dec 4 · 7:30 PM").
    when: priced.starts_at_display
      ? {
          display: priced.starts_at_display,
          machine: priced.starts_at ?? "",
          unzoned: priced.starts_at_unzoned === true,
        }
      : null,
    buy: {
      sellableId: String(priced.page_id),
      slug: priced.slug,
      kind: priced.sellable_kind,
      priceCents: String(priced.price_cents),
      maxQty: priced.max_qty == null ? "" : String(priced.max_qty),
      thumb: page.thumb ?? "",
    },
  };
}
