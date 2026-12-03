// Product/Offer JSON-LD unit tests (ECOM-FRESH-M2c). Pure — the builder has zero core imports
// and returns plain objects, so it tests standalone. That matters more here than usual:
// `frontend-react` has NO jsdom and NO component-test tooling (vitest is node-only, `.test.ts`
// only), so anything not extracted to a pure module is testable ONLY through Docker.

import { describe, expect, it } from "vitest";

import type { EventRead, OfferRead, PhysicalGoodRead, ServiceRead, VariantRead } from "./ecom-api";
import { sellableNodes, type OfferPolicy } from "./sellable-jsonld";

/** Offers for a fixture whose selections are exactly its rows (no price-only set, no value
 *  pictures) — what the server derives for such a sellable (ECOM-VAR-01). */
function offersFromRows<T extends { variants: VariantRead[] }>(read: T): T & { offers: OfferRead[] } {
  return {
    ...read,
    offers: read.variants.map((v) => ({
      options: v.options,
      price_cents: v.price_cents,
      price_display: v.price_display,
      availability: v.availability,
      image_media_id: null,
    })),
  };
}

const BASE = {
  pillarSlug: "shop",
  sellableSlug: "cold-brew",
  title: "Cold Brew Blend",
  siteName: "Ember & Rye",
  siteDomain: "emberandrye.test",
};

const physical: PhysicalGoodRead = {
  page_id: "11111111-1111-1111-1111-111111111111",
  sellable_kind: "physical_good",
  brand: null,
  price_cents: 1999,
  currency: "USD",
  price_display: "$19.99",
  availability: { display: "3 left", schema_org: "InStock" },
  option_sets: [],
  variants: [],
  offers: [],
  price_only_key: null,
  gallery_name: null,
  pitch: null,
  rating_average: null,
  rating_count: null,
  addon: null,
  addon_page_id: null,
  inventory_units: 3,
  sku: null,
  gtin: null,
};

const service: ServiceRead = {
  page_id: "22222222-2222-2222-2222-222222222222",
  sellable_kind: "service",
  brand: null,
  price_cents: 5000,
  currency: "USD",
  price_display: "$50.00",
  availability: { display: null, schema_org: "InStock" },
  option_sets: [],
  variants: [],
  offers: [],
  price_only_key: null,
  gallery_name: null,
  pitch: null,
  rating_average: null,
  rating_count: null,
  addon: null,
  addon_page_id: null,
  bookable: "offered",
};

function offerOf(nodes: object[]): Record<string, unknown> {
  return (nodes[0] as Record<string, Record<string, unknown>>).offers;
}

describe("price parity", () => {
  it("emits the SAME NUMBER the page displays, in schema.org's form", () => {
    // The two representations differ in FORM by necessity — Offer.price must be a bare
    // numeric, so it cannot literally be "$19.99". What must hold is that they are the same
    // NUMBER, because both are exact functions of one integer price_cents. This assertion is
    // the real parity guarantee: strip the currency symbol and the two must agree.
    const nodes = sellableNodes({ ...BASE, read: physical });
    expect(offerOf(nodes).price).toBe("19.99");
    expect(physical.price_display.replace(/[^0-9.]/g, "")).toBe(
      offerOf(nodes).price,
    );
  });

  it("has no float drift across the whole minor-unit domain", () => {
    for (let minor = 0; minor < 100; minor += 1) {
      const nodes = sellableNodes({
        ...BASE,
        read: { ...physical, price_cents: 1900 + minor },
      });
      expect(offerOf(nodes).price).toBe(`19.${String(minor).padStart(2, "0")}`);
    }
  });

  it("carries the availability token from the same derivation the page showed", () => {
    const nodes = sellableNodes({
      ...BASE,
      read: {
        ...physical,
        inventory_units: 0,
        availability: { display: "Out of stock", schema_org: "OutOfStock" },
      },
    });
    expect(offerOf(nodes).availability).toBe("https://schema.org/OutOfStock");
  });
});

describe("node shape per facet", () => {
  it("a physical good is one Product node", () => {
    const nodes = sellableNodes({ ...BASE, read: physical });
    expect(nodes).toHaveLength(1);
    expect((nodes[0] as Record<string, unknown>)["@type"]).toBe("Product");
  });

  it("a service is Product PLUS Service", () => {
    // The Product/Offer spine is required for BOTH — Google carries rich results for Product,
    // not Service — and the Service node is additive for engines that reason over Service.
    const nodes = sellableNodes({ ...BASE, read: service });
    expect(nodes.map((n) => (n as Record<string, unknown>)["@type"])).toEqual([
      "Product",
      "Service",
    ]);
  });

  it("Madi's Rich Results run: the cover is Product.image, absolute; absent → no key", () => {
    const [withCover] = sellableNodes({
      ...BASE,
      read: physical,
      coverMediaId: "0f0f0f0f-0000-4000-8000-000000000001",
    }) as Record<string, unknown>[];
    expect(withCover.image).toBe(
      "https://emberandrye.test/api/media/0f0f0f0f-0000-4000-8000-000000000001",
    );
    const [without] = sellableNodes({ ...BASE, read: physical, coverMediaId: null });
    expect(without).not.toHaveProperty("image");
  });

  it("brand falls back to the site's name — as a Brand, not an Organization (Madi, 2026-09-17)", () => {
    // Google's Product parser flags an Organization here ("Invalid object type for field
    // brand"); the site's name is the brand when the sellable declares none.
    const nodes = sellableNodes({ ...BASE, read: physical });
    expect((nodes[0] as Record<string, unknown>).brand).toEqual({
      "@type": "Brand",
      name: "Ember & Rye",
    });
  });

  it("uses the sellable's own brand when set", () => {
    const nodes = sellableNodes({
      ...BASE,
      read: { ...physical, brand: "Rockstar" },
    });
    expect((nodes[0] as Record<string, unknown>).brand).toEqual({
      "@type": "Brand",
      name: "Rockstar",
    });
  });
});

describe("honest emptiness", () => {
  it("omits identifiers the author never supplied", () => {
    const node = sellableNodes({ ...BASE, read: physical })[0] as Record<
      string,
      unknown
    >;
    // An empty sku is worse than no sku — it asserts a blank identifier.
    expect(node).not.toHaveProperty("sku");
    expect(node).not.toHaveProperty("gtin");
    expect(node).not.toHaveProperty("description");
  });

  it("emits identifiers that were supplied", () => {
    const node = sellableNodes({
      ...BASE,
      description: "A slow-steeped blend.",
      read: { ...physical, sku: "RSB-01", gtin: "012345678905" },
    })[0] as Record<string, unknown>;
    expect(node.sku).toBe("RSB-01");
    expect(node.gtin).toBe("012345678905");
    expect(node.description).toBe("A slow-steeped blend.");
  });

  it("emits no aggregateRating and no review[] when the page has no rated reviews", () => {
    // ADR-0058 §7 (amended 2026-09-17 by ECOM-REV-01): an empty rating scaffold is the hollow
    // structured data that earns a manual action, so a page with nothing rated carries NEITHER
    // key — not a zero, not an empty list.
    for (const read of [physical, service]) {
      for (const node of sellableNodes({ ...BASE, read, reviews: [] })) {
        expect(node).not.toHaveProperty("aggregateRating");
        expect(node).not.toHaveProperty("review");
      }
    }
    const zero = { ...physical, rating_average: 0, rating_count: 0 };
    expect(sellableNodes({ ...BASE, read: zero })[0]).not.toHaveProperty("aggregateRating");
  });

  it("ECOM-REV-01 §6: aggregateRating is the band's two numbers; review[] is the displayed reviews, nested", () => {
    const rated = { ...physical, rating_average: 4.67, rating_count: 3 };
    const reviews = [
      {
        "@type": "Review",
        author: { "@type": "Person", name: "Sam" },
        reviewRating: { "@type": "Rating", ratingValue: 5, bestRating: 5, worstRating: 1 },
        reviewBody: "Slept through the night.",
        datePublished: "2026-09-17T00:00:00Z",
      },
    ];
    const [product] = sellableNodes({ ...BASE, read: rated, reviews }) as Record<string, unknown>[];
    expect(product.aggregateRating).toEqual({
      "@type": "AggregateRating",
      ratingValue: 4.67,
      reviewCount: 3,
      bestRating: 5,
      worstRating: 1,
    });
    // Nested as given — the node is core's, without @context (a nested node carries none).
    expect(product.review).toEqual(reviews);
    expect((product.review as object[])[0]).not.toHaveProperty("@context");
    // The Service twin of a service sellable carries neither: the rating is the Product's.
    const nodes = sellableNodes({ ...BASE, read: { ...service, rating_average: 5, rating_count: 1 }, reviews });
    expect(nodes[0]).toHaveProperty("aggregateRating");
    expect(nodes[1]).not.toHaveProperty("aggregateRating");
    expect(nodes[1]).not.toHaveProperty("review");
  });

  it("states no shipping and no return policy when the shop has said nothing (BACKLOG-0220)", () => {
    const offer = offerOf(sellableNodes({ ...BASE, read: physical }));
    expect(offer).not.toHaveProperty("shippingDetails");
    expect(offer).not.toHaveProperty("hasMerchantReturnPolicy");
  });
});

describe("shipping and returns on the Offer — BACKLOG-0220", () => {
  // Rockstar's shape: $10 for 1–2 items, $15 for 3+, free over $150, ships in the US,
  // 30-day returns stated on /shipping-returns.
  const RSB: OfferPolicy = {
    oneItemShippingCents: 1000,
    freeOverCents: 15000,
    shipsToCountry: "US",
    returnCategory: "finite",
    returnDays: 30,
    returnsPath: "/shipping-returns",
  };
  const withPolicy = (policy: Partial<OfferPolicy>, read = physical) =>
    offerOf(sellableNodes({ ...BASE, read, shopPolicy: { ...RSB, ...policy } }));

  it("states the ONE-item band as the Offer's shipping rate, to the stated country", () => {
    expect(withPolicy({}).shippingDetails).toEqual({
      "@type": "OfferShippingDetails",
      shippingRate: { "@type": "MonetaryAmount", value: "10.00", currency: "USD" },
      shippingDestination: { "@type": "DefinedRegion", addressCountry: "US" },
    });
  });

  it("never states a delivery time — the shop records none", () => {
    const ship = withPolicy({}).shippingDetails as Record<string, unknown>;
    expect(ship).not.toHaveProperty("deliveryTime");
  });

  it("one item at or over the free-over line ships at 0.00, as the till charges it", () => {
    const dear = { ...physical, price_cents: 15000, price_display: "$150.00" };
    const ship = withPolicy({}, dear).shippingDetails as Record<string, Record<string, unknown>>;
    expect(ship.shippingRate.value).toBe("0.00");
    const under = { ...physical, price_cents: 14999, price_display: "$149.99" };
    const shipUnder = withPolicy({}, under).shippingDetails as Record<string, Record<string, unknown>>;
    expect(shipUnder.shippingRate.value).toBe("10.00");
  });

  it("no threshold → the band, whatever the price", () => {
    const dear = { ...physical, price_cents: 90000, price_display: "$900.00" };
    const ship = withPolicy({ freeOverCents: null }, dear).shippingDetails as Record<
      string,
      Record<string, unknown>
    >;
    expect(ship.shippingRate.value).toBe("10.00");
  });

  it("states nothing about shipping without a destination or without a band", () => {
    expect(withPolicy({ shipsToCountry: null })).not.toHaveProperty("shippingDetails");
    expect(withPolicy({ oneItemShippingCents: null })).not.toHaveProperty("shippingDetails");
  });

  it("states the return policy: country, category, window and the page that says it", () => {
    expect(withPolicy({}).hasMerchantReturnPolicy).toEqual({
      "@type": "MerchantReturnPolicy",
      applicableCountry: "US",
      returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
      merchantReturnDays: 30,
      merchantReturnLink: "https://emberandrye.test/shipping-returns",
    });
  });

  it("an unlimited or no-returns policy carries no window; no page → no link", () => {
    const unlimited = withPolicy({ returnCategory: "unlimited", returnDays: null, returnsPath: null })
      .hasMerchantReturnPolicy as Record<string, unknown>;
    expect(unlimited.returnPolicyCategory).toBe("https://schema.org/MerchantReturnUnlimitedWindow");
    expect(unlimited).not.toHaveProperty("merchantReturnDays");
    expect(unlimited).not.toHaveProperty("merchantReturnLink");
    const none = withPolicy({ returnCategory: "not_permitted", returnDays: null })
      .hasMerchantReturnPolicy as Record<string, unknown>;
    expect(none.returnPolicyCategory).toBe("https://schema.org/MerchantReturnNotPermitted");
  });

  it("states no return policy without a country or a category — a returns page alone says too little", () => {
    expect(withPolicy({ shipsToCountry: null })).not.toHaveProperty("hasMerchantReturnPolicy");
    expect(withPolicy({ returnCategory: null, returnDays: null })).not.toHaveProperty(
      "hasMerchantReturnPolicy",
    );
    expect(withPolicy({ returnCategory: "finite", returnDays: null })).not.toHaveProperty(
      "hasMerchantReturnPolicy",
    );
  });

  it("a service states neither — it ships nothing", () => {
    const nodes = sellableNodes({ ...BASE, read: service, shopPolicy: RSB });
    const offer = offerOf(nodes);
    expect(offer).not.toHaveProperty("shippingDetails");
    expect(offer).not.toHaveProperty("hasMerchantReturnPolicy");
  });

  it("selections that STRADDLE the line state no rate — no one number is true of one item", () => {
    const offer = (cents: number) => ({
      options: [],
      price_cents: cents,
      price_display: `$${(cents / 100).toFixed(2)}`,
      availability: { display: null, schema_org: "InStock" as const },
      image_media_id: null,
    });
    const straddle = { ...physical, offers: [offer(14000), offer(16000)] };
    expect(withPolicy({}, straddle)).not.toHaveProperty("shippingDetails");
    // …while the return policy, which does not depend on the price, is still stated.
    expect(withPolicy({}, straddle)).toHaveProperty("hasMerchantReturnPolicy");
    const allOver = { ...physical, offers: [offer(15000), offer(16000)] };
    const ship = withPolicy({}, allOver).shippingDetails as Record<string, Record<string, unknown>>;
    expect(ship.shippingRate.value).toBe("0.00");
  });

  it("the price still matches the visible price", () => {
    expect(withPolicy({}).price).toBe("19.99");
  });
});

describe("urls", () => {
  it("builds an absolute sellable url under the pillar", () => {
    const node = sellableNodes({ ...BASE, read: physical })[0] as Record<
      string,
      unknown
    >;
    expect(node.url).toBe("https://emberandrye.test/shop/cold-brew");
  });

  it("falls back to a same-origin relative url with no domain configured", () => {
    const node = sellableNodes({
      ...BASE,
      siteDomain: "",
      read: physical,
    })[0] as Record<string, unknown>;
    expect(node.url).toBe("/shop/cold-brew");
  });
});

describe("the event facet emits Event, not a bare Product", () => {
  const event: EventRead = {
    page_id: "33333333-3333-3333-3333-333333333333",
    sellable_kind: "event",
    brand: null,
    price_cents: 2500,
    currency: "USD",
    price_display: "$25.00",
    availability: { display: "3 seats left", schema_org: "InStock" },
    option_sets: [],
    variants: [],
    offers: [],
    price_only_key: null,
    gallery_name: null,
    pitch: null,
    rating_average: null,
    rating_count: null,
    addon: null,
    addon_page_id: null,
    capacity: 3,
    starts_at: "2026-08-16T02:00:00Z",
    ends_at: null,
    event_state: null,
  };

  it("is an Event with offers, and ONLY that node", () => {
    // A ticketed occurrence is an Event in schema.org's vocabulary — that is the type an
    // answer engine reasons over for "what's on this weekend". Emitting Product AND Event
    // would assert two things about one item; Event.offers already carries price and
    // availability for a shopping surface.
    const nodes = sellableNodes({ ...BASE, read: event });
    expect(nodes).toHaveLength(1);
    const node = nodes[0] as Record<string, unknown>;
    expect(node["@type"]).toBe("Event");
    expect(node.startDate).toBe("2026-08-16T02:00:00Z");
    expect((node.offers as Record<string, unknown>).price).toBe("25.00");
  });

  it("carries the availability token the page showed", () => {
    const soldOut = sellableNodes({
      ...BASE,
      read: {
        ...event,
        capacity: 0,
        availability: { display: "Sold out", schema_org: "SoldOut" },
      },
    })[0] as Record<string, unknown>;
    expect((soldOut.offers as Record<string, unknown>).availability).toBe(
      "https://schema.org/SoldOut",
    );
  });

  it("omits endDate when the event has no stated end", () => {
    const node = sellableNodes({ ...BASE, read: event })[0] as Record<
      string,
      unknown
    >;
    expect(node).not.toHaveProperty("endDate");
  });

  it("emits endDate when there is one", () => {
    const node = sellableNodes({
      ...BASE,
      read: { ...event, ends_at: "2026-08-16T04:00:00Z" },
    })[0] as Record<string, unknown>;
    expect(node.endDate).toBe("2026-08-16T04:00:00Z");
  });

  it("emits NO location — inventing one is hollow structured data", () => {
    // The substrate stores no venue. An empty location node is exactly the kind of
    // richer-looking lie that earns a manual action; silence is honest until a story
    // adds the field.
    const node = sellableNodes({ ...BASE, read: event })[0] as Record<
      string,
      unknown
    >;
    expect(node).not.toHaveProperty("location");
  });
});

// ── Variants (ECOM-FRESH-M2g) ────────────────────────────────────────────────────────────

describe("a sellable with variants advertises a RANGE, not one price", () => {
  const sized = offersFromRows({
    ...physical,
    availability: { display: null, schema_org: "InStock" },
    option_sets: [
    {
      key: "Size",
      values: ["Small", "Large"],
      counts: true,
      details: [
        { value: "Small", image_media_id: null, price_delta_cents: 0 },
        { value: "Large", image_media_id: null, price_delta_cents: 0 },
      ],
    },
  ],
    variants: [
      {
        options: [{ key: "Size", value: "Small" }],
        price_cents: 2800,
        price_display: "$28.00",
        availability: { display: "Out of stock", schema_org: "OutOfStock" },
        price_override_cents: null,
        count_available: null,
      },
      {
        options: [{ key: "Size", value: "Large" }],
        price_cents: 3200,
        price_display: "$32.00",
        availability: { display: null, schema_org: "InStock" },
        price_override_cents: null,
        count_available: null,
      },
    ],
  });

  it("emits AggregateOffer over the combinations a buyer can actually get", () => {
    // Small is $28 and sold out; Large is $32 and on the shelf. Advertising $28.00 would
    // be a price nobody can pay today — the exact parity break a single Offer would cause.
    const [product] = sellableNodes({ ...BASE, read: sized });
    const offer = (product as Record<string, Record<string, unknown>>).offers;
    expect(offer["@type"]).toBe("AggregateOffer");
    expect(offer.lowPrice).toBe("32.00");
    expect(offer.highPrice).toBe("32.00");
    expect(offer.offerCount).toBe(2);
    expect("price" in offer).toBe(false);
  });

  it("still describes the catalogue when every combination is gone", () => {
    // The offer's own `availability` is what says it is unavailable; a Product with no
    // price at all would be worse than a price with an honest OutOfStock beside it.
    const allGone = offersFromRows({
      ...sized,
      availability: { display: "Out of stock", schema_org: "OutOfStock" },
      variants: sized.variants.map((v) => ({
        ...v,
        availability: { display: "Out of stock", schema_org: "OutOfStock" },
      })),
    });
    const [product] = sellableNodes({ ...BASE, read: allGone });
    const offer = (product as Record<string, Record<string, unknown>>).offers;
    expect(offer.lowPrice).toBe("28.00");
    expect(offer.highPrice).toBe("32.00");
    expect(offer.availability).toBe("https://schema.org/OutOfStock");
  });

  it("ranges over the OFFERS, so a price-only adjustment is inside the high price — ECOM-VAR-01 R5", () => {
    const engraved = {
      ...sized,
      price_only_key: "engraving",
      offers: sized.offers.flatMap((o) => [
        { ...o, options: [...o.options, { key: "engraving", value: "none" }] },
        {
          ...o,
          options: [...o.options, { key: "engraving", value: "initials" }],
          price_cents: o.price_cents + 1000,
          price_display: `$${((o.price_cents + 1000) / 100).toFixed(2)}`,
        },
      ]),
    };
    const [product] = sellableNodes({ ...BASE, read: engraved });
    const offer = (product as Record<string, Record<string, unknown>>).offers;
    expect(offer.offerCount).toBe(4);
    expect(offer.lowPrice).toBe("32.00");
    expect(offer.highPrice).toBe("42.00");
  });

  it("lists the cover and every distinct value picture as Product.image — ECOM-VAR-01 AC-VAR.6", () => {
    const gold = "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b";
    const pictured = {
      ...sized,
      option_sets: [
        {
          key: "Size",
          values: ["Small", "Large"],
          counts: true,
          details: [
            { value: "Small", image_media_id: null, price_delta_cents: 0 },
            { value: "Large", image_media_id: gold, price_delta_cents: 0 },
          ],
        },
      ],
    };
    const [product] = sellableNodes({ ...BASE, read: pictured, coverMediaId: "0f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b" });
    expect((product as Record<string, unknown>).image).toEqual([
      "https://emberandrye.test/api/media/0f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b",
      `https://emberandrye.test/api/media/${gold}`,
    ]);
    // Only the cover: a single string, as before.
    const [plain] = sellableNodes({ ...BASE, read: sized, coverMediaId: "0f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b" });
    expect((plain as Record<string, unknown>).image).toBe("https://emberandrye.test/api/media/0f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b");
  });

  it("leaves a variant-less sellable on a plain Offer — AC-M2g.03", () => {
    const [product] = sellableNodes({ ...BASE, read: physical });
    const offer = (product as Record<string, Record<string, unknown>>).offers;
    expect(offer["@type"]).toBe("Offer");
    expect(offer.price).toBe("19.99");
  });
});

describe("the whole-cart rate card on the Offer — BACKLOG-0220b", () => {
  // John, 2026-09-24: "free over $150 should be entire cart, not just single item calc".
  // Rockstar's card: $10 for 1–2 items, $15 for 3+, free when the cart reaches $150.
  const CARD: OfferPolicy = {
    oneItemShippingCents: 1000,
    freeOverCents: 15000,
    bands: [
      { minItems: 1, maxItems: 2, cents: 1000 },
      { minItems: 3, maxItems: null, cents: 1500 },
    ],
    shipsToCountry: "US",
    returnCategory: null,
    returnDays: null,
    returnsPath: null,
  };
  const shipOf = (policy: Partial<OfferPolicy>, read = physical) =>
    offerOf(
      sellableNodes({ ...BASE, read, shopPolicy: { ...CARD, ...policy } }),
    ).shippingDetails as Record<string, unknown> | undefined;
  const US = { "@type": "DefinedRegion", addressCountry: "US" };
  const usd = (value: string) => ({
    "@type": "MonetaryAmount",
    value,
    currency: "USD",
  });

  it("states every band by ITEM COUNT and the free line by ORDER VALUE, at 0.00", () => {
    expect(shipOf({})).toEqual({
      "@type": "OfferShippingDetails",
      shippingRate: usd("10.00"),
      shippingDestination: US,
      hasShippingService: {
        "@type": "ShippingService",
        shippingConditions: [
          {
            "@type": "ShippingConditions",
            shippingDestination: US,
            numItems: {
              "@type": "QuantitativeValue",
              minValue: 1,
              maxValue: 2,
            },
            shippingRate: usd("10.00"),
          },
          {
            "@type": "ShippingConditions",
            shippingDestination: US,
            numItems: { "@type": "QuantitativeValue", minValue: 3 },
            shippingRate: usd("15.00"),
          },
          {
            "@type": "ShippingConditions",
            shippingDestination: US,
            orderValue: {
              "@type": "MonetaryAmount",
              minValue: 150,
              currency: "USD",
            },
            shippingRate: usd("0.00"),
          },
        ],
      },
    });
  });

  it("the free line is a condition on the ORDER — never folded into a per-item rate", () => {
    const service = shipOf({})!.hasShippingService as {
      shippingConditions: Record<string, unknown>[];
    };
    const free = service.shippingConditions.filter((c) => "orderValue" in c);
    expect(free).toHaveLength(1);
    expect(free[0]).not.toHaveProperty("numItems");
  });

  it("no threshold → the bands alone, no order-value condition", () => {
    const service = shipOf({ freeOverCents: null })!.hasShippingService as {
      shippingConditions: Record<string, unknown>[];
    };
    expect(service.shippingConditions).toHaveLength(2);
    expect(service.shippingConditions.some((c) => "orderValue" in c)).toBe(
      false,
    );
  });

  it("selections that straddle the line drop the one-item rate but keep the whole card", () => {
    const offer = (cents: number) => ({
      options: [],
      price_cents: cents,
      price_display: `$${(cents / 100).toFixed(2)}`,
      availability: { display: null, schema_org: "InStock" as const },
      image_media_id: null,
    });
    const straddle = { ...physical, offers: [offer(12000), offer(18000)] };
    const ship = shipOf({}, straddle)!;
    expect(ship).not.toHaveProperty("shippingRate");
    expect(ship).toHaveProperty("hasShippingService");
  });

  it("no destination → nothing; no bands and no one-item rate → nothing", () => {
    expect(shipOf({ shipsToCountry: null })).toBeUndefined();
    expect(shipOf({ bands: [], oneItemShippingCents: null })).toBeUndefined();
  });

  it("never states a transit or delivery time — the shop records none", () => {
    expect(JSON.stringify(shipOf({}))).not.toMatch(
      /transitTime|deliveryTime|handlingTime/,
    );
  });
});
