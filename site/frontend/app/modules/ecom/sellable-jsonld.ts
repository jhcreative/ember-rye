// Product/Offer JSON-LD for a sellable page (ECOM-FRESH-M2c, ADR-0058 / ADR-0041). A sellable
// is a CORE child page of the /shop pillar rendered by core — so this node is contributed
// through the ADR-0041/0046 `pageJsonLd` seam: core calls the ecom module's pageJsonLd, this
// builder returns PLAIN OBJECTS, and CORE serializes + `<`-escapes them (serializeJsonLd). So
// this file does its own NO escaping and has ZERO core imports (the blog-post-jsonld.ts
// posture) — it unit-tests standalone.

import type { SellableRead } from "./ecom-api";
import { absoluteUrl, sellablePath } from "./ecom-index";

export interface SellableJsonLdInput {
  /** The storefront pillar slug (roots the sellable URL: /{pillar}/{sellable}). */
  pillarSlug: string;
  /** The sellable page's own slug. */
  sellableSlug: string;
  /** The page title → Product.name. */
  title: string;
  /** The page's meta description → Product.description. Empty/absent → omitted. */
  description?: string | null;
  /** The commerce extension read — the SAME object the body rendered from. */
  read: SellableRead;
  /** Site/Organization name — the brand fallback + Service provider. */
  siteName: string;
  /** Bare domain for absolute URLs; '' → same-origin relative. */
  siteDomain: string;
  /** ECOM-REV-01 §6 — the `Review` nodes (no `@context`) of the reviews the page DISPLAYS,
   *  built by core's one Review emitter (`ctx.pageReviews`). Nested under `Product.review[]`
   *  so Google reads them as reviews OF this product. Omitted / empty → no `review` key. */
  reviews?: readonly Record<string, unknown>[];
  /** The page's authored cover (`thumbnail_media_id`) → `Product.image`, absolute. Madi's Rich
   *  Results run (2026-09-17): `image` is REQUIRED for Merchant listings and recommended for
   *  Product snippets; the sellable page shows this exact picture. Null/absent → omitted. */
  coverMediaId?: string | null;
  /** BACKLOG-0220 — the shop's shipping-and-returns statement, from the public storefront
   *  read. Null/absent (or any field unset) → the Offer states nothing on that subject. */
  shopPolicy?: OfferPolicy | null;
}

/** What the shop has SAID about shipping and returns — the storefront read, field for field.
 *  Every field is the merchant's setting or null; nothing here is derived except
 *  `oneItemShippingCents`, which the server resolved from the band table. */
export interface OfferPolicy {
  /** The band a ONE-item order pays (the band starting at 1); null with no bands. */
  oneItemShippingCents: number | null;
  /** The order value at which shipping is waived; null = no threshold. Judged by checkout on
   *  the WHOLE cart (BACKLOG-0197: the discounted value of its physical goods), never per item. */
  freeOverCents: number | null;
  /** BACKLOG-0220b — the rate card, band by band, as checkout charges it: per ORDER, by the
   *  count of physical items. Empty with no bands (optional so older callers state none). */
  bands?: ShippingBand[];
  /** ISO 3166-1 alpha-2 — the one destination the shop ships to. */
  shipsToCountry: string | null;
  returnCategory: "finite" | "unlimited" | "not_permitted" | null;
  returnDays: number | null;
  /** The site path of the page that states the policy in words. */
  returnsPath: string | null;
}

/** One band of the rate card: `[minItems, maxItems]` inclusive, `maxItems` null = open-ended. */
export interface ShippingBand {
  minItems: number;
  maxItems: number | null;
  cents: number;
}

const RETURN_CATEGORY: Record<NonNullable<OfferPolicy["returnCategory"]>, string> = {
  finite: "https://schema.org/MerchantReturnFiniteReturnWindow",
  unlimited: "https://schema.org/MerchantReturnUnlimitedWindow",
  not_permitted: "https://schema.org/MerchantReturnNotPermitted",
};

/**
 * `shippingDetails` — BACKLOG-0220 (the one-item rate), widened by 0220b (the shop's whole
 * policy, John 2026-09-24: "free over $150 should be entire cart, not just single item calc").
 *
 * ecom08 left shipping out because it is charged per ORDER, by band, so "the shipping price of
 * this product" does not exist. That stays true, and this node never says otherwise:
 *
 * - `shippingRate` is the price of shipping an order of ONE of this item — the band that
 *   starts at 1, or 0.00 when one item alone reaches the free-over line (a one-item cart IS
 *   the whole cart then). When a product's selections STRADDLE the line, no one number is true
 *   of one item, so no `shippingRate` is stated.
 * - `hasShippingService` states the rate card the way checkout applies it (schema.org:
 *   OfferShippingDetails.hasShippingService → ShippingService.shippingConditions →
 *   ShippingConditions `numItems` / `orderValue` / `shippingRate`, verified 2026-09-24): one
 *   condition per band by ITEM COUNT, and one ORDER-VALUE condition, `orderValue.minValue` =
 *   the free-over line, at 0.00. Google applies the lowest-cost condition that matches, which
 *   is exactly the till's rule: a cart at or over the line ships free whatever its count.
 *   schema.org cannot say "judged after discounts, on shippable goods only" (BACKLOG-0197's
 *   precise rule); `orderValue` is the nearest true statement, and the ticket records the gap.
 *
 * Null — state nothing — when the shop has not said where it ships (no destination is a
 * guess, PQ-5), or when there is neither a determinable one-item rate nor a band to state.
 * `deliveryTime` / `transitTime` are never stated: the shop records no handling or transit.
 */
function shippingDetails(
  policy: OfferPolicy,
  lowCents: number,
  highCents: number,
  currency: string,
): Record<string, unknown> | null {
  if (!policy.shipsToCountry) return null;
  const destination = { "@type": "DefinedRegion", addressCountry: policy.shipsToCountry };
  const money = (cents: number) => ({
    "@type": "MonetaryAmount",
    value: bareprice(cents),
    currency,
  });

  let oneItem: number | null = policy.oneItemShippingCents;
  if (oneItem != null && policy.freeOverCents != null) {
    if (lowCents >= policy.freeOverCents) oneItem = 0;
    else if (highCents >= policy.freeOverCents) oneItem = null;
  }

  const bands = policy.bands ?? [];
  const conditions: Record<string, unknown>[] = bands.map((b) => {
    const numItems: Record<string, unknown> = {
      "@type": "QuantitativeValue",
      minValue: b.minItems,
    };
    if (b.maxItems != null) numItems.maxValue = b.maxItems;
    return {
      "@type": "ShippingConditions",
      shippingDestination: destination,
      numItems,
      shippingRate: money(b.cents),
    };
  });
  if (bands.length > 0 && policy.freeOverCents != null) {
    conditions.push({
      "@type": "ShippingConditions",
      shippingDestination: destination,
      orderValue: {
        "@type": "MonetaryAmount",
        minValue: Number(bareprice(policy.freeOverCents)),
        currency,
      },
      shippingRate: money(0),
    });
  }

  if (oneItem == null && conditions.length === 0) return null;
  const node: Record<string, unknown> = { "@type": "OfferShippingDetails" };
  if (oneItem != null) node.shippingRate = money(oneItem);
  node.shippingDestination = destination;
  if (conditions.length > 0) {
    node.hasShippingService = { "@type": "ShippingService", shippingConditions: conditions };
  }
  return node;
}

/**
 * `hasMerchantReturnPolicy` — only when the shop has stated BOTH where it sells (the policy's
 * `applicableCountry`) and which kind of policy it keeps. A returns page alone says there IS a
 * policy but not what it is; the category is not inferred from the page's words. The link and
 * the window are added when set.
 */
function returnPolicy(policy: OfferPolicy, siteDomain: string): Record<string, unknown> | null {
  if (!policy.shipsToCountry || !policy.returnCategory) return null;
  if (policy.returnCategory === "finite" && policy.returnDays == null) return null;
  const node: Record<string, unknown> = {
    "@type": "MerchantReturnPolicy",
    applicableCountry: policy.shipsToCountry,
    returnPolicyCategory: RETURN_CATEGORY[policy.returnCategory],
  };
  if (policy.returnCategory === "finite") node.merchantReturnDays = policy.returnDays;
  if (policy.returnsPath) node.merchantReturnLink = absoluteUrl(siteDomain, policy.returnsPath);
  return node;
}

/**
 * The bare numeric price schema.org wants ("19.99"), derived from the SAME integer
 * `price_cents` the server formatted into the visible `price_display` ("$19.99").
 *
 * WHY NOT REUSE `price_display` DIRECTLY: `Offer.price` must be a bare number — a "$" in it is
 * invalid structured data. So the two representations necessarily differ in FORM. What makes
 * this parity rather than duplication is that both are exact, deterministic functions of ONE
 * integer: there is no float in the path and no second source of truth. `price_cents / 100` to
 * two decimals is exact over the money domain. A test asserts the two agree numerically, which
 * is the property that actually matters — a buyer and a crawler must never read different
 * NUMBERS, even though they read different STRINGS (ADR-0058 §4).
 */
function bareprice(priceCents: number): string {
  return (priceCents / 100).toFixed(2);
}

/**
 * Build the schema.org nodes for a sellable: `[Product]` for a physical good, `[Product,
 * Service]` for a service — the Product/Offer spine is REQUIRED for both (Google carries rich
 * results for Product, not Service), plus an additive Service node for engines that reason
 * over Service.
 *
 * `aggregateRating` (ECOM-REV-01 §6, ADR-0058 §7 as amended 2026-09-17): emitted ONLY when
 * the read carries a count ≥ 1, from the SAME two numbers the page's band shows —
 * `rating_average` / `rating_count`, which the backend derives over the displayed corpus
 * (BACKLOG-0153, `reviews_rating_by_page`; a declared summary when the feed has one). A
 * page with no rated reviews carries neither key: an empty rating scaffold is the hollow
 * structured data that earns a manual action (Google: `reviewCount` ≥ 1 or nothing).
 * `bestRating` is stated because Google's parser assumes 5 only when told.
 *
 * `review[]`: the displayed reviews, nested — see `SellableJsonLdInput.reviews`.
 *
 * Draft hiding is upstream in index.ts, explicitly — not implicitly via a 404, because
 * `apiFetch` deliberately CAN read a draft on an authenticated preview render.
 */
export function sellableNodes(input: SellableJsonLdInput): object[] {
  const {
    read,
    title,
    description,
    pillarSlug,
    sellableSlug,
    siteName,
    siteDomain,
  } = input;
  const url = absoluteUrl(siteDomain, sellablePath(pillarSlug, sellableSlug));

  // WITH VARIANTS, ONE PRICE WOULD BE A HALF-TRUTH (ECOM-FRESH-M2g). A shirt whose Small is
  // $28 and whose Large is $32 has no single `price`, and emitting the sellable's base
  // number is exactly the parity break this module is otherwise strict about: with Small
  // sold out, a crawler would advertise $28.00 for a shirt nobody can buy at $28.00.
  //
  // schema.org's answer is AggregateOffer, and the range is taken over the combinations a
  // buyer can ACTUALLY get — an available-only low/high, so the advertised floor is a price
  // that can be paid today. If nothing is available the range still describes the catalogue
  // (every price it lists), because the offer node's `availability` is what says it is gone;
  // dropping the numbers there would leave a Product with no price at all.
  //
  // The range runs over the OFFERS (ECOM-VAR-01) — every purchasable selection, so a
  // price-only adjustment ("+ engraving") is inside the high price and a shop that only
  // sells "$42 + engraving" does not advertise $42.
  const buyable = read.offers.filter(
    (o) => o.availability.schema_org === "InStock",
  );
  const priced = (buyable.length > 0 ? buyable : read.offers).map(
    (o) => o.price_cents,
  );
  const offer: Record<string, unknown> =
    read.offers.length > 0
      ? {
          "@type": "AggregateOffer",
          lowPrice: bareprice(Math.min(...priced)),
          highPrice: bareprice(Math.max(...priced)),
          offerCount: read.offers.length,
          priceCurrency: read.currency,
          availability: `https://schema.org/${read.availability.schema_org}`,
          url,
        }
      : {
          "@type": "Offer",
          price: bareprice(read.price_cents),
          priceCurrency: read.currency,
          // The SAME derivation the visible availability cue came from — one call, two
          // representations, so the page and the crawler cannot disagree (ADR-0058 §5 rule 8).
          availability: `https://schema.org/${read.availability.schema_org}`,
          url,
        };

  // Shipping and returns (BACKLOG-0220) — physical goods only: a service or an event ships
  // nothing and is not returned the way a parcel is. See `shippingDetails` for why a
  // one-item rate is true of an Offer when a per-product rate (ecom08's objection) is not.
  if (read.sellable_kind === "physical_good" && input.shopPolicy) {
    const low = read.offers.length > 0 ? Math.min(...priced) : read.price_cents;
    const high = read.offers.length > 0 ? Math.max(...priced) : read.price_cents;
    const ship = shippingDetails(input.shopPolicy, low, high, read.currency);
    if (ship) offer.shippingDetails = ship;
    const returns = returnPolicy(input.shopPolicy, siteDomain);
    if (returns) offer.hasMerchantReturnPolicy = returns;
  }

  const product: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: title,
    // brand = the sellable's own brand when set, else the site's name — as a `Brand` either
    // way (Google's Product parser wants Brand here and flags Organization; Madi, 2026-09-17).
    brand: { "@type": "Brand", name: read.brand || siteName },
    url,
    offers: offer,
  };
  if (description) product.description = description;
  // `image`: the cover first, then every DISTINCT value picture (ECOM-VAR-01 — a gold and a
  // silver photograph are both this product; schema.org takes a list, and a crawler shown
  // one metal for a two-metal pendant is shown less than the merchant knows). A single
  // string when there is only the cover, as before.
  const pictures: string[] = [];
  if (input.coverMediaId) pictures.push(input.coverMediaId);
  for (const set of read.option_sets) {
    for (const d of set.details) {
      if (d.image_media_id && !pictures.includes(d.image_media_id)) pictures.push(d.image_media_id);
    }
  }
  if (pictures.length === 1) {
    product.image = absoluteUrl(siteDomain, `/api/media/${pictures[0]}`);
  } else if (pictures.length > 1) {
    product.image = pictures.map((id) => absoluteUrl(siteDomain, `/api/media/${id}`));
  }
  if (read.rating_count != null && read.rating_count >= 1 && read.rating_average != null) {
    product.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: read.rating_average,
      reviewCount: read.rating_count,
      bestRating: 5,
      worstRating: 1,
    };
  }
  if (input.reviews && input.reviews.length > 0) {
    product.review = [...input.reviews];
  }

  if (read.sellable_kind === "physical_good") {
    // Identifiers only when the author supplied them — an empty `sku` is worse than no sku.
    if (read.sku) product.sku = read.sku;
    if (read.gtin) product.gtin = read.gtin;
    return [product];
  }

  if (read.sellable_kind === "event") {
    // An event emits `Event` with `offers` — NOT a bare Product. A ticketed occurrence is
    // an Event in schema.org's vocabulary, and that is the type an answer engine reasons
    // over for "what's on this weekend". The Product node is dropped for this facet
    // rather than emitted alongside: describing one occurrence as both a Product and an
    // Event asserts two things about one item, and `Event.offers` already carries the
    // price and availability a shopping surface needs.
    const event: Record<string, unknown> = {
      "@context": "https://schema.org",
      "@type": "Event",
      name: title,
      startDate: read.starts_at,
      // The stored instant carries its own offset, so no timezone guess is made here —
      // presentation localises it, structured data states the absolute moment.
      organizer: { "@type": "Organization", name: siteName },
      url,
      offers: offer,
    };
    if (read.ends_at) event.endDate = read.ends_at;
    if (description) event.description = description;
    // `location` is deliberately ABSENT: the substrate stores none, and inventing one (or
    // emitting an empty node) is the hollow structured data that earns a manual action.
    // A later story that adds a venue adds the field; until then silence is honest.
    return [event];
  }

  // A service additionally describes itself as a Service, provided by the site.
  const service: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Service",
    name: title,
    provider: { "@type": "Organization", name: siteName },
    url,
  };
  if (description) service.description = description;
  return [product, service];
}
