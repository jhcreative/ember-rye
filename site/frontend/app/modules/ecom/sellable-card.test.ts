// The product card primitive — the AC-M10.05 assertions that lived in core's render-page suite
// until 2026-09-14, when the card became this module's (`sellable-card.ts`). They test the
// primitive directly through the feed-record adapter; core's suite keeps only the SEAM
// (`ModuleEntry.feedCard`: a module card is rendered when registered, the generic card when not).
import { describe, expect, it } from "vitest";

import type { FeedItemView } from "../../lib/feed-template";
import { renderSellableCard, sellableCardFromFeedItem, sellableCardFromListItem } from "./sellable-card";

const IMG =
  '<img class="tlr-feed-img tlr-feed-img--product" src="/api/media/22222222-2222-4222-8222-222222222222?w=400" srcset="/api/media/22222222-2222-4222-8222-222222222222?w=400 400w, /api/media/22222222-2222-4222-8222-222222222222?w=900 900w" sizes="(max-width: 640px) 46vw, 200px" alt="" loading="lazy">';

const productItem = (over: Record<string, unknown> = {}): FeedItemView =>
  ({
    title: "Rockstar Woman",
    link: "/shop/rockstar-woman",
    description: "A bold blend.",
    slug: "rockstar-woman",
    sellable_id: "11111111-1111-4111-8111-111111111111",
    sellable_kind: "physical_good",
    price_cents: 2400,
    price_display: "$24.00",
    from_price: false,
    availability: "InStock",
    has_variants: false,
    max_qty: 5,
    cta_label: "Add to cart",
    image_media_id: "22222222-2222-4222-8222-222222222222",
    image_url: "/api/media/22222222-2222-4222-8222-222222222222",
    ...over,
  }) as unknown as FeedItemView;

const card = (over: Record<string, unknown> = {}) => renderSellableCard(sellableCardFromFeedItem(productItem(over), IMG));

describe("sellable card — the one product card", () => {
  it("AC-M10.05 — an in-stock, variant-less product: cover + name in ONE link, price as text, and the page's own Add-to-cart wrapper", () => {
    const html = card();
    expect(html).toContain('class="tlr-feed-product"');
    // One anchor wraps cover and name — one accessible link, nothing aria-hidden.
    expect(html).toContain('<a class="tlr-feed-product-link" href="/shop/rockstar-woman">');
    expect(html).toContain(IMG);
    // The name on its own line, then ONE meta line — price (and, when the page places a reviews
    // feed, the stars + count) — both inside the link (John, 2026-09-14).
    expect(html).toContain(
      '<span class="tlr-feed-product-line"><span class="tlr-feed-name tlr-feed-name--product">Rockstar Woman</span></span><span class="tlr-feed-product-meta"><span class="tlr-feed-product-price">$24.00</span></span></a>',
    );
    expect((html.match(/href="\/shop\/rockstar-woman"/g) ?? []).length).toBe(1);
    // The cart contract: the sellable page's buy wrapper, verbatim, hidden until enhanced.
    expect(html).toContain('<div class="tlr-feed-product-buy" hidden data-tlr-line data-variants=""');
    expect(html).toContain('data-page-id="11111111-1111-4111-8111-111111111111"');
    expect(html).toContain('data-slug="rockstar-woman"');
    expect(html).toContain('data-title="Rockstar Woman"');
    expect(html).toContain('data-kind="physical_good"');
    expect(html).toContain('data-price-cents="2400"');
    expect(html).toContain('data-price-display="$24.00"');
    expect(html).toContain('data-max-qty="5"');
    expect(html).toContain('data-thumb="22222222-2222-4222-8222-222222222222"');
    expect(html).toContain('<button type="button" class="tlr-feed-product-add" data-tlr-cart-add>Add to cart</button>');
    expect(html).not.toContain('class="tlr-feed-cta"');
  });

  it("carries the rating the page's reviews feed gives it — stars and a count, no numeric average; nothing when there is none", () => {
    const rated = card({ rating_average: 4.8, rating_count: 18 });
    expect(rated).toContain('<span class="tlr-feed-product-rating"><span class="tlr-review-stars" role="img" aria-label="4.8 out of 5 stars">');
    expect(rated).toContain('<span class="tlr-feed-product-rating-count">18 reviews</span>');
    expect(rated).not.toContain("4.8 ·");
    // The FILL rounds (4.8 → five gold stars, as the StarRating primitive does) while the
    // label keeps the decimal; a floored fill drew four stars under a "4.8" label.
    expect((rated.match(/tlr-star-on/g) ?? []).length).toBe(5);
    const low = card({ rating_average: 4.4, rating_count: 3 });
    expect((low.match(/tlr-star-on/g) ?? []).length).toBe(4);
    expect(low).toContain('aria-label="4.4 out of 5 stars"');
    expect(card({ rating_average: 5, rating_count: 1 })).toContain("1 review</span>");
    expect(card()).not.toContain("tlr-feed-product-rating");
    expect(card({ rating_average: 0, rating_count: 0 })).not.toContain("tlr-feed-product-rating");
  });

  it("AC-M10.05 — a variant sellable cannot be added blind: 'Choose options' links to the page, no cart wrapper", () => {
    const html = card({ has_variants: true, from_price: true, price_display: "$30.00", cta_label: "Choose options" });
    expect(html).toContain('<span class="tlr-feed-product-price">from $30.00</span>');
    expect(html).toContain('<a class="tlr-feed-cta" href="/shop/rockstar-woman">Choose options</a>');
    expect(html).not.toContain("data-tlr-cart-add");
    expect(html).not.toContain("data-tlr-line");
  });

  it("AC-M10.05 — a sold-out product stays on the rail, says so in the page's words, and offers no control", () => {
    const html = card({ availability: "OutOfStock", availability_display: "Out of stock", max_qty: 0, cta_label: undefined });
    expect(html).toContain('<span class="tlr-feed-product-price">$24.00</span></span></a>');
    expect(html).toContain('<div class="tlr-feed-product-action"><span class="tlr-feed-product-note">Out of stock</span></div>');
    expect(html).not.toContain("data-tlr-cart-add");
    expect(html).not.toContain('class="tlr-feed-cta"');
  });

  it("AC-M10.05 — an event's card shows its moment in the site's clock and adds a seat", () => {
    const html = card({
      title: "Marcus Bell Trio", link: "/shop/marcus-bell-trio", slug: "marcus-bell-trio", sellable_kind: "event",
      price_cents: 3500, price_display: "$35.00", max_qty: 40,
      starts_at: "2026-09-15T23:00:00+00:00", starts_at_display: "Tuesday, September 15, 2026 at 7:00 PM",
    });
    expect(html).toContain('<p class="tlr-feed-product-when"><time datetime="2026-09-15T23:00:00+00:00">Tuesday, September 15, 2026 at 7:00 PM</time></p>');
    expect(html).not.toContain("(UTC)");
    expect(html).toContain('data-kind="event"');
    expect(html).toContain('data-max-qty="40"');
  });

  it("AC-M10.05 — an event with no site zone says (UTC) rather than presenting a wrong hour", () => {
    const html = card({ sellable_kind: "event", starts_at: "2026-09-15T23:00:00+00:00", starts_at_display: "Tuesday, September 15, 2026 at 11:00 PM", starts_at_unzoned: true });
    expect(html).toContain('11:00 PM</time> <span class="tlr-feed-product-note">(UTC)</span></p>');
  });

  it("a record missing its line fields renders no dead control, and every value is escaped", () => {
    const html = card({ title: 'Tee "XL" <b>', sellable_id: undefined, link: "javascript:alert(1)" });
    expect(html).not.toContain("data-tlr-cart-add");
    expect(html).toContain('<div class="tlr-feed-product-link">');
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Tee &quot;XL&quot; &lt;b&gt;");
  });

  it("the storefront adapter draws the same card from a typed list item", () => {
    const html = renderSellableCard(
      sellableCardFromListItem(
        {
          slug: "rockstar-woman", page_id: "11111111-1111-4111-8111-111111111111" as never, sellable_kind: "physical_good",
          price_cents: 6900, price_display: "$69.00", from_price: false, availability: "InStock", availability_display: null,
          has_variants: false, max_qty: 9999, rating_average: 5, rating_count: 18,
        },
        { title: "Rockstar Woman", href: "/shop/rockstar-woman", thumb: "22222222-2222-4222-8222-222222222222" },
        IMG,
      ),
    );
    expect(html).toContain('<span class="tlr-feed-name tlr-feed-name--product">Rockstar Woman</span>');
    expect(html).toContain('<span class="tlr-feed-product-price">$69.00</span>');
    expect(html).toContain("18 reviews");
    expect(html).toContain('data-price-cents="6900"');
    expect(html).toContain('<button type="button" class="tlr-feed-product-add" data-tlr-cart-add>Add to cart</button>');
    // A good carries no moment, so its card has no date line.
    expect(html).not.toContain("tlr-feed-product-when");
  });

  it("BACKLOG-0557 (SH1): an event's storefront card says day, date and time under its name", () => {
    const html = renderSellableCard(
      sellableCardFromListItem(
        {
          slug: "hollis", page_id: "11111111-1111-4111-8111-111111111111" as never, sellable_kind: "event",
          price_cents: 3500, price_display: "$35.00", from_price: false, availability: "InStock", availability_display: null,
          has_variants: false, max_qty: 50, starts_at: "2026-12-05T00:30:00+00:00", starts_at_display: "Fri Dec 4 · 7:30 PM",
        },
        { title: "Hollis Brand Quartet", href: "/shop/hollis", thumb: null },
        IMG,
      ),
    );
    expect(html).toContain(
      '<p class="tlr-feed-product-when"><time datetime="2026-12-05T00:30:00+00:00">Fri Dec 4 · 7:30 PM</time>',
    );
    expect(html).not.toContain("(UTC)");
    expect(html.indexOf("Hollis Brand Quartet")).toBeLessThan(html.indexOf("Fri Dec 4"));
  });
});
