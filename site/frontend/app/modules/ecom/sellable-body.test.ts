// The sellable body builder (ECOM-FRESH-M2c). Pure — the escaping tag and the pre-rendered
// block body are passed in and mirrored structurally, so this composes and tests without core.
//
// The `html` stub below escapes with the same *rules* core's tag uses (that is the contract
// being relied on), so an escaping assertion here is meaningful rather than tautological.

import { describe, expect, it } from "vitest";

import type { EventRead, OfferRead, PhysicalGoodRead, ServiceRead, VariantRead } from "./ecom-api";
import {
  buildSellableBody,
  type HtmlTag,
  type RawHtmlValue,
} from "./sellable-body";

function esc(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object" && value !== null && "__tlrRaw" in value) {
    return (value as RawHtmlValue).__tlrRaw;
  }
  if (Array.isArray(value)) return value.map(esc).join("");
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const html: HtmlTag = (strings, ...values) =>
  strings.reduce(
    (out, s, i) => out + s + (i < values.length ? esc(values[i]) : ""),
    "",
  );

const raw = (s: string): RawHtmlValue => ({ __tlrRaw: s });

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

const BLOCKS = raw("<section><p>Authored copy.</p></section>");

describe("price", () => {
  it("renders the SERVER-formatted price string verbatim", () => {
    // Never re-formats price_cents on this side: the JSON-LD emits the same number derived
    // from the same integer, and a client-side toFixed here is exactly the drift that breaks.
    const out = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS });
    expect(out).toContain("$19.99");
    // The integer appears in exactly ONE place — the cart line's `data-price-cents`, which is
    // display cache for a basket subtotal and is re-priced server-side at checkout regardless
    // (AC-M3a.05 / AC-M3b.08). Stripping that attribute restores the original guarantee this
    // test was written for at M2c: no rendered price is derived from cents on this side.
    expect(out.replace(/data-price-cents="\d+"/g, "")).not.toContain("1999");
  });
});

describe("availability is quiet when healthy", () => {
  it("renders the cue when there is one", () => {
    const out = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS });
    expect(out).toContain("3 left");
  });

  it("renders NO availability element at all when quiet", () => {
    // A null display means comfortable stock or an offered service. There must be no empty
    // element and no "In stock" badge — a scarcity cue is signal, a health badge is noise.
    const out = buildSellableBody({ html, read: service, blocksHtml: BLOCKS });
    expect(out).not.toContain("tlr-sellable__availability");
    expect(out).not.toContain("In stock");
  });

  it("says out of stock when it is", () => {
    const out = buildSellableBody({
      html,
      read: {
        ...physical,
        inventory_units: 0,
        availability: { display: "Out of stock", schema_org: "OutOfStock" },
      },
      blocksHtml: BLOCKS,
    });
    expect(out).toContain("Out of stock");
  });
});

describe("shipping", () => {
  it("is silent when shipping is free", () => {
    // null = ships free. A "Free shipping" badge on every item is chrome; silence is the
    // honest default, consistent with quiet-when-healthy availability.
    const out = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS });
    expect(out).not.toContain("tlr-sellable__shipping");
  });

  it("never states a per-item shipping cost (ecom08 — shipping is per order)", () => {
    const out = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS });
    expect(out).not.toContain("tlr-sellable__shipping");
    expect(out).not.toContain("shipping");
  });

  it("never offers shipping on a service", () => {
    const out = buildSellableBody({ html, read: service, blocksHtml: BLOCKS });
    expect(out).not.toContain("shipping");
  });

  it("keeps the sentence intact regardless of source formatting", () => {
    // REGRESSION (2026-07-30): a note built across several lines of a tagged template put
    // the file's INDENTATION into the emitted HTML. Rendered output must never depend on
    // source formatting, so each sentence is composed once and interpolated once. The
    // availability note is the surviving single-sentence line; assert it has no interior
    // run of whitespace.
    const out = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS });
    const note = /<p class="tlr-sellable__availability">([^<]*)<\/p>/.exec(
      out,
    )?.[1];
    expect(note).toBe("3 left");
  });
});

describe("the trust boundary", () => {
  it("escapes every dynamic value through the html tag", () => {
    // price_display is server-produced, but the seam's guarantee is that NOTHING reaches the
    // output unescaped — including a value that "cannot" contain markup. That is the property
    // a reviewer checks, so it is the property asserted.
    const out = buildSellableBody({
      html,
      read: { ...physical, price_display: '<img src=x onerror="alert(1)">' },
      blocksHtml: BLOCKS,
    });
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img src=x");
  });

  it("places the core-rendered block body verbatim", () => {
    // The ONE raw input: core already rendered and escaped it, and the module must neither
    // re-render nor re-escape it.
    const out = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS });
    expect(out).toContain("<section><p>Authored copy.</p></section>");
  });

  it("emits no h1 — the page heading is core's", () => {
    // A second h1 was the documented seeded-page offender; the module owns the BODY only.
    const out = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS });
    expect(out).not.toContain("<h1");
  });

  it("carries the facet as a data attribute for styling, not a class soup", () => {
    const out = buildSellableBody({ html, read: service, blocksHtml: BLOCKS });
    expect(out).toContain('data-sellable-kind="service"');
  });
});

// ── The buy controls (ECOM-FRESH-M3a) ────────────────────────────────────────────────────

const eventRead: EventRead = {
  page_id: "33333333-3333-3333-3333-333333333333",
  sellable_kind: "event",
  brand: null,
  price_cents: 3500,
  currency: "USD",
  price_display: "$35.00",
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
  capacity: 50,
  starts_at: "2026-09-18T19:30:00-04:00",
  ends_at: null,
  event_state: null,
};

describe("which control appears is a property of the FACET", () => {
  it("gives a physical good both verbs — AC-M3a.01", () => {
    const out = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS });
    expect(out).toContain("data-tlr-cart-add");
    expect(out).toContain("data-tlr-cart-buy");
  });

  it("gives an event both verbs — two people, one order", () => {
    const out = buildSellableBody({
      html,
      read: eventRead,
      blocksHtml: BLOCKS,
    });
    expect(out).toContain("data-tlr-cart-add");
    expect(out).toContain("data-tlr-cart-buy");
  });

  it("gives a service Buy now ONLY, and no basket control anywhere", () => {
    // A $500 planning fee is a conversation, not an impulse basket item (John, 2026-07-31).
    const out = buildSellableBody({ html, read: service, blocksHtml: BLOCKS });
    expect(out).toContain("data-tlr-cart-buy");
    expect(out).not.toContain("data-tlr-cart-add");
    expect(out).not.toContain("Add to cart");
  });
});

describe("an unavailable sellable cannot be added — AC-M3a.04", () => {
  it("renders one DISABLED control carrying the server's reason", () => {
    const out = buildSellableBody({
      html,
      read: {
        ...physical,
        inventory_units: 0,
        availability: { display: "Out of stock", schema_org: "OutOfStock" },
      },
      blocksHtml: BLOCKS,
    });
    expect(out).toContain("disabled");
    expect(out).toContain("Out of stock");
    // No line data at all: there is nothing for the enhancer to bind, so the control cannot
    // be made to work by a client-side edit.
    expect(out).not.toContain("data-tlr-line");
    expect(out).not.toContain("data-tlr-cart-add");
  });

  it("follows the SERVER's judgment, not a second derivation", () => {
    // A sold-out event still has seats on paper when the date has passed; the server resolves
    // that ordering once (ADR-0058 §5 rule 8) and the page must not re-litigate it.
    const out = buildSellableBody({
      html,
      read: {
        ...eventRead,
        capacity: 12,
        availability: {
          display: "This event has passed",
          schema_org: "OutOfStock",
        },
      },
      blocksHtml: BLOCKS,
    });
    expect(out).toContain("This event has passed");
    expect(out).not.toContain("data-tlr-cart-add");
  });
});

describe("the line's display data rides on the wrapper", () => {
  it("carries everything the cart caches, once", () => {
    const out = buildSellableBody({
      html,
      read: physical,
      blocksHtml: BLOCKS,
      title: "Ember & Rye tee",
      slug: "ember-rye-tee",
    });
    expect(out).toContain(
      'data-page-id="11111111-1111-1111-1111-111111111111"',
    );
    expect(out).toContain('data-slug="ember-rye-tee"');
    expect(out).toContain('data-kind="physical_good"');
    expect(out).toContain('data-price-cents="1999"');
    expect(out).toContain('data-price-display="$19.99"');
    expect(out).toContain('data-max-qty="3"');
  });

  it("escapes the title like every other dynamic value", () => {
    const out = buildSellableBody({
      html,
      read: physical,
      blocksHtml: BLOCKS,
      title: '"><script>alert(1)</script>',
      slug: "x",
    });
    expect(out).not.toContain("<script>");
    expect(out).toContain("&quot;&gt;&lt;script&gt;");
  });

  it("leaves a service's cap empty rather than inventing one", () => {
    const out = buildSellableBody({ html, read: service, blocksHtml: BLOCKS });
    expect(out).toContain('data-max-qty=""');
  });

  it("is HIDDEN until the enhancer reveals it — no dead button with JS off", () => {
    const out = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS });
    expect(out).toContain("hidden");
  });
});

// ── The option selectors (ECOM-FRESH-M2g) ────────────────────────────────────────────────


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

const SIZED: PhysicalGoodRead = offersFromRows({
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
      price_cents: 1999,
      price_display: "$19.99",
      availability: { display: "Out of stock", schema_org: "OutOfStock" },
      price_override_cents: null,
      count_available: null,
    },
    {
      options: [{ key: "Size", value: "Large" }],
      price_cents: 2299,
      price_display: "$22.99",
      availability: { display: null, schema_org: "InStock" },
      price_override_cents: null,
      count_available: null,
    },
  ],
});

// ECOM-VAR-01 — the picture follows the choice; a price-only set renders like any other.
const GOLD = "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const COVER = "0f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const PICTURED: PhysicalGoodRead = {
  ...physical,
  availability: { display: null, schema_org: "InStock" },
  price_only_key: "engraving",
  option_sets: [
    {
      key: "metal",
      values: ["gold", "silver"],
      counts: true,
      details: [
        { value: "gold", image_media_id: GOLD, price_delta_cents: 0 },
        { value: "silver", image_media_id: null, price_delta_cents: 0 },
      ],
    },
    {
      key: "engraving",
      values: ["none", "initials"],
      counts: false,
      details: [
        { value: "none", image_media_id: null, price_delta_cents: 0 },
        { value: "initials", image_media_id: null, price_delta_cents: 1000 },
      ],
    },
  ],
  variants: [
    { options: [{ key: "metal", value: "gold" }], price_cents: 1999, price_display: "$19.99", availability: { display: null, schema_org: "InStock" }, price_override_cents: null, count_available: 2 },
    { options: [{ key: "metal", value: "silver" }], price_cents: 1999, price_display: "$19.99", availability: { display: null, schema_org: "InStock" }, price_override_cents: null, count_available: 5 },
  ],
  offers: [
    { options: [{ key: "metal", value: "gold" }, { key: "engraving", value: "none" }], price_cents: 1999, price_display: "$19.99", availability: { display: null, schema_org: "InStock" }, image_media_id: GOLD },
    { options: [{ key: "metal", value: "gold" }, { key: "engraving", value: "initials" }], price_cents: 2999, price_display: "$29.99", availability: { display: null, schema_org: "InStock" }, image_media_id: GOLD },
    { options: [{ key: "metal", value: "silver" }, { key: "engraving", value: "none" }], price_cents: 1999, price_display: "$19.99", availability: { display: null, schema_org: "InStock" }, image_media_id: null },
    { options: [{ key: "metal", value: "silver" }, { key: "engraving", value: "initials" }], price_cents: 2999, price_display: "$29.99", availability: { display: null, schema_org: "InStock" }, image_media_id: null },
  ],
};

describe("variations (ECOM-VAR-01)", () => {
  it("renders the price-only set as a select like any other, and embeds the OFFERS as the choices", () => {
    const out = buildSellableBody({ html, read: PICTURED, blocksHtml: BLOCKS, thumbMediaId: COVER });
    expect(out).toContain('data-tlr-variant="engraving"');
    expect(out).toContain('<option value="initials">initials</option>');
    // Four choices, each with its resolved cover — the matrix the enhancer prices from.
    const matrix = /data-variants="([^"]*)"/.exec(out)?.[1] ?? "";
    const choices = JSON.parse(matrix.replace(/&quot;/g, '"')) as { values: string[]; image: string | null }[];
    expect(choices).toHaveLength(4);
    expect(choices[0]).toMatchObject({ values: ["gold", "none"], image: GOLD });
    expect(choices[2]).toMatchObject({ values: ["silver", "none"], image: null });
  });

  it("server-renders the LOADED selection's picture — gold preselected shows gold before any script — AC-VAR.2", () => {
    const out = buildSellableBody({ html, read: PICTURED, blocksHtml: BLOCKS, thumbMediaId: COVER });
    // The choice cover is visible with gold; the default cover stands hidden behind it.
    const choiceTag = /<img[^>]*data-tlr-choice-cover[^>]*>/.exec(out)?.[0] ?? "";
    expect(choiceTag).toContain(`src="/api/media/${GOLD}?w=400"`);
    expect(choiceTag).not.toContain("hidden");
    expect(out).toContain("<div data-tlr-default-cover hidden>");
    expect(out).toContain(`/api/media/${COVER}?w=400`);
    // The cart line caches the picture the buyer is looking at; the page's cover is kept beside it.
    expect(out).toContain(`data-thumb="${GOLD}"`);
    expect(out).toContain(`data-thumb-default="${COVER}"`);
    // No media id ever reaches CSS (R3).
    expect(out).not.toMatch(/style="[^"]*url\(/);
  });

  it("when the loaded selection has no picture, the default shows and the choice cover waits hidden", () => {
    const silverFirst: PhysicalGoodRead = {
      ...PICTURED,
      option_sets: [
        { ...PICTURED.option_sets[0], values: ["silver", "gold"], details: [...PICTURED.option_sets[0].details].reverse() },
        PICTURED.option_sets[1],
      ],
    };
    const out = buildSellableBody({ html, read: silverFirst, blocksHtml: BLOCKS, thumbMediaId: COVER });
    expect(out).toContain("<div data-tlr-default-cover>");
    expect(out).toMatch(/data-tlr-choice-cover[^>]*hidden/);
    expect(out).toContain(`data-thumb="${COVER}"`);
  });

  it("a sellable without value pictures renders the media column exactly as before", () => {
    const out = buildSellableBody({ html, read: SIZED, blocksHtml: BLOCKS, thumbMediaId: COVER });
    expect(out).not.toContain("data-tlr-choice-cover");
    expect(out).not.toContain("data-tlr-default-cover");
    expect(out).toContain('class="tlr-sellable__cover"');
    expect(out).toContain(`/api/media/${COVER}?w=400`);
  });
});

describe("a sellable with option sets", () => {
  it("renders one native select per set, named by the author's key — AC-M2g.01/.07", () => {
    const out = buildSellableBody({ html, read: SIZED, blocksHtml: BLOCKS });
    expect(out).toContain('data-tlr-variant="Size"');
    expect(out).toContain("<select");
    // A native control is keyboard-, pointer- and screen-reader-operable before we write a
    // line. A hand-rolled listbox would be 200 lines to reach the same place.
    expect(out).not.toContain('role="listbox"');
  });

  it("pre-selects the author's FIRST AVAILABLE value — the row is live on load (John, 2026-09-17)", () => {
    // Supersedes M2g's "pre-selects nothing" on the storefront: a buyer changes a default rather
    // than answering a question. Small is unavailable in SIZED, so Large is the default.
    const out = buildSellableBody({ html, read: SIZED, blocksHtml: BLOCKS });
    expect(out).not.toContain("Choose size");
    expect(out).toContain('<option value="Large" selected>Large</option>');
    expect(out.split(" selected>").length - 1).toBe(1);
  });

  it("disables a sold-out value and says so in its own label — AC-M2g.06", () => {
    const out = buildSellableBody({ html, read: SIZED, blocksHtml: BLOCKS });
    expect(out).toContain("Small — unavailable");
    // The reason is in the LABEL, not only in styling: a visual strike-through that reads
    // the same to a screen reader would be a cue only some buyers get.
    expect(out).toMatch(/<option value="Small" disabled>/);
    expect(out).toContain('<option value="Large" selected>Large</option>');
  });

  it("embeds the priced matrix for the enhancer, escaped like any other value", () => {
    const out = buildSellableBody({ html, read: SIZED, blocksHtml: BLOCKS });
    expect(out).toContain("data-variants=");
    expect(out).toContain("&quot;Large&quot;"); // JSON escaped as an attribute value
    expect(out).not.toContain('data-variants="[{"');
  });

  it("renders NOTHING extra for a sellable with no variants — AC-M2g.03", () => {
    const out = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS });
    expect(out).not.toContain("data-tlr-variant");
    expect(out).not.toContain("tlr-sellable__options");
    expect(out).toContain('data-variants=""');
  });

  it("the quantity box carries its unit in the accessible name and no visible caption (BACKLOG-0192)", () => {
    const out = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS });
    // "Quantity of items": the unit in plain words, no dash (PQ-34), the same form as the
    // cart's stepper (quantityAriaLabel).
    expect(out).toContain('aria-label="Quantity of items"');
    expect(out).not.toMatch(/aria-label="Quantity [\u2013\u2014]/);
    expect(out).not.toContain("tlr-sellable__qty-label");
    expect(out).not.toContain(">QTY<");
  });

  it("reads as one row: metal → price → qty → Buy now → Add to cart (John, 2026-09-17)", () => {
    const out = buildSellableBody({ html, read: SIZED, blocksHtml: BLOCKS });
    const group = out.slice(out.indexOf("data-tlr-line"));
    const at = (needle: string) => group.indexOf(needle);
    expect(at("data-tlr-variant")).toBeGreaterThan(-1);
    expect(at("data-tlr-variant")).toBeLessThan(at("tlr-sellable__price"));
    expect(at("tlr-sellable__price")).toBeLessThan(at("data-tlr-qty"));
    expect(at("data-tlr-qty")).toBeLessThan(at("data-tlr-cart-buy"));
    expect(at("data-tlr-cart-buy")).toBeLessThan(at("data-tlr-cart-add"));
    // the price lives in the row the enhancer updates, and nowhere else
    expect(out.split("tlr-sellable__price").length - 1).toBe(1);
  });

  it("offers the add-on as a checkbox in the row, with its own price, after qty (John, 2026-09-17)", () => {
    const chain = {
      page_id: "22222222-2222-4222-8222-222222222222",
      slug: "a-sterling-chain",
      title: "a sterling chain",
      sellable_kind: "physical_good" as const,
      price_cents: 800,
      price_display: "$8.00",
      availability: { display: null, schema_org: "InStock" },
      price_override_cents: null,
      count_available: null,
      image_media_id: "33333333-3333-4333-8333-333333333333",
    };
    const out = buildSellableBody({
      html,
      read: { ...physical, addon: chain },
      blocksHtml: BLOCKS,
    });
    const group = out.slice(out.indexOf("data-tlr-line"));
    expect(group).toContain("add a sterling chain?");
    expect(group).toContain(
      'data-addon-page-id="22222222-2222-4222-8222-222222222222"',
    );
    expect(group).toContain('data-addon-price-display="$8.00"');
    // the add-on's cover rides the checkbox so its cart line is pictured (v0.9.83 item 1)
    expect(group).toContain('data-addon-thumb="33333333-3333-4333-8333-333333333333"');
    expect(group.indexOf("data-tlr-qty")).toBeLessThan(
      group.indexOf("data-tlr-addon"),
    );
    expect(group.indexOf("data-tlr-addon")).toBeLessThan(
      group.indexOf("data-tlr-cart-buy"),
    );
  });

  it("a sold-out add-on is shown, disabled, and says so — never silently gone (PQ-5)", () => {
    const chain = {
      page_id: "22222222-2222-4222-8222-222222222222",
      slug: "a-sterling-chain",
      title: "a sterling chain",
      sellable_kind: "physical_good" as const,
      price_cents: 800,
      price_display: "$8.00",
      availability: { display: "Out of stock", schema_org: "OutOfStock" },
      price_override_cents: null,
      count_available: null,
      image_media_id: null,
    };
    const out = buildSellableBody({
      html,
      read: { ...physical, addon: chain },
      blocksHtml: BLOCKS,
    });
    expect(out).toContain("add a sterling chain? — Out of stock");
    expect(out).toMatch(/tlr-sellable__addon-input" disabled/);
    expect(out).not.toContain("data-tlr-addon");
  });

  it("renders no add-on cell when none is offered", () => {
    const out = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS });
    expect(out).not.toContain("tlr-sellable__addon");
  });

  it("shows the choice and the price WITHOUT JavaScript; only the controls wait for the enhancer (Cesar, 2026-09-17)", () => {
    const out = buildSellableBody({ html, read: SIZED, blocksHtml: BLOCKS });
    const group = out.slice(out.indexOf("data-tlr-line"));
    expect(out).not.toMatch(/class="tlr-sellable__buy"\s+hidden/);
    expect(group).toContain(
      'class="tlr-sellable__controls" hidden data-tlr-controls',
    );
    const hiddenAt = group.indexOf("data-tlr-controls");
    expect(group.indexOf("tlr-sellable__price")).toBeLessThan(hiddenAt);
    expect(group.indexOf("data-tlr-variant")).toBeLessThan(hiddenAt);
    expect(group.indexOf("data-tlr-qty")).toBeGreaterThan(hiddenAt);
    expect(group.indexOf("data-tlr-cart-buy")).toBeGreaterThan(hiddenAt);
  });

  it("a sold-out sellable still states its price", () => {
    const out = buildSellableBody({
      html,
      read: {
        ...physical,
        inventory_units: 0,
        availability: { display: "Out of stock", schema_org: "OutOfStock" },
      },
      blocksHtml: BLOCKS,
    });
    expect(out).toContain("tlr-sellable__buy--out");
    expect(out).toContain('<p class="tlr-sellable__price">$19.99</p>');
  });

  it("keeps the option markup INSIDE the buy group the enhancer reads", () => {
    // The enhancer finds a selection via `closest('[data-tlr-line]')`; a selector rendered
    // outside that wrapper would look fine and never reach the cart.
    const out = buildSellableBody({ html, read: SIZED, blocksHtml: BLOCKS });
    const group = out.slice(out.indexOf("data-tlr-line"));
    expect(group.indexOf("data-tlr-variant")).toBeLessThan(
      group.indexOf("data-tlr-cart-add"),
    );
  });
});

// ── The pitch beside the cover (v0.9.83 item 2; was ECOM-PDP-01's lead split) ─────────────
//
// What these lock down: the pitch is the author's OWN field, rendered whole beside the cover;
// the authored body renders below it in full — no Section lifted, split or budgeted; and
// without a pitch the fold is picture + price + controls. The rating line's absence is
// asserted, not just its presence — zero stars is a claim.

describe("the pitch", () => {
  const base = () => ({
    html,
    read: physical,
    blocksHtml: raw(
      '<section class="lead"><h2>Lead</h2><p>ALL OF THE LEAD</p></section><section>THE REST</section>',
    ),
  });

  it("renders the author's pitch whole beside the cover; the whole body follows below, in order", () => {
    const out = buildSellableBody({
      ...base(),
      pitchHtml: raw("<p><strong>Rockstar Woman</strong> helps.</p><ul><li>Manage dryness</li></ul>"),
    });
    const detail = out.slice(
      out.indexOf("tlr-sellable__detail"),
      out.indexOf("tlr-sellable__foot"),
    );
    expect(detail).toContain("tlr-sellable__pitch");
    expect(detail).toContain("<p><strong>Rockstar Woman</strong> helps.</p>");
    expect(detail).toContain("<li>Manage dryness</li>");
    // Nothing budgeted, nothing disclosed.
    expect(out).not.toContain("tlr-sellable__more");
    expect(out).not.toContain("tlr-sellable__pitch-extra");
    // The lead is NOT in the column and IS below, whole, before the rest.
    expect(detail).not.toContain("ALL OF THE LEAD");
    expect(out.indexOf("ALL OF THE LEAD")).toBeGreaterThan(out.indexOf("tlr-sellable__foot"));
    expect(out.indexOf("ALL OF THE LEAD")).toBeLessThan(out.indexOf("THE REST"));
    // Once.
    expect(out.split("ALL OF THE LEAD").length - 1).toBe(1);
  });

  it("without a pitch the fold is the picture, the price and the controls; the body is untouched", () => {
    for (const pitchHtml of [null, undefined]) {
      const out = buildSellableBody({ ...base(), pitchHtml });
      expect(out).not.toContain("tlr-sellable__pitch");
      expect(out).toContain("tlr-sellable__foot");
      expect(out.indexOf("ALL OF THE LEAD")).toBeGreaterThan(out.indexOf("tlr-sellable__foot"));
    }
  });

  it("the rating line is the card's primitive, FIRST in the body under the band, and ABSENT when there are no rated reviews", () => {
    const rated = buildSellableBody({
      ...base(),
      pitchHtml: raw("<p>Intro.</p>"),
      read: { ...physical, rating_average: 4.5, rating_count: 18 },
    });
    expect(rated).toContain("tlr-sellable__rating");
    expect(rated).toContain("tlr-review-stars");
    expect(rated).toContain("18 reviews");
    // The count is a LINK to the page's reviews anchor (John, 2026-09-17) — wherever the
    // author placed the feed below the fold, the click lands on it. No script.
    expect(rated).toMatch(
      /<a class="tlr-sellable__rating-link" href="#reviews"\s*>/,
    );
    // Under the h1 + subtitle (core's band), before the offer grid — not inside the hero column
    // and not in the foot (John, 2026-09-17).
    expect(rated.indexOf("tlr-sellable__rating")).toBeLessThan(
      rated.indexOf("tlr-sellable__offer"),
    );
    expect(rated.indexOf("tlr-sellable__rating")).toBeLessThan(
      rated.indexOf("tlr-sellable__pitch"),
    );
    for (const read of [
      { ...physical, rating_average: null, rating_count: null },
      { ...physical, rating_average: 0, rating_count: 0 },
    ]) {
      const out = buildSellableBody({ ...base(), read });
      expect(out).not.toContain("tlr-sellable__rating");
      expect(out).not.toContain("tlr-review-stars");
    }
  });
});

// ── BACKLOG-0195 — the trust strip ─────────────────────────────────────────────────────────
describe("the trust strip", () => {
  const strip = [
    { caption: "100% plant based ingredients" },
    { caption: "Chemical & cruelty free" },
    { caption: "Free shipping over $135" },
  ];

  it("renders a list of the captions with a DECORATIVE mark and nothing to click", () => {
    const out = buildSellableBody({
      html,
      read: physical,
      blocksHtml: BLOCKS,
      trustStrip: strip,
      siteIconMark: "/api/media/mark.png?w=192",
    });
    const stripHtml = out.slice(out.indexOf('<ul class="tlr-trust'), out.indexOf("</ul>"));
    expect(stripHtml.startsWith('<ul class="tlr-trust')).toBe(true);
    expect((stripHtml.match(/<li class="tlr-trust__item">/g) ?? []).length).toBe(3);
    expect((stripHtml.match(/tlr-trust__mark/g) ?? []).length).toBe(3);
    expect(stripHtml).toContain('alt=""');
    expect(stripHtml).not.toContain("<a ");
    expect(stripHtml).not.toContain("<button");
    // Escaped, verbatim — the merchant's words, not markup.
    expect(stripHtml).toContain("Chemical &amp; cruelty free");
    // Under the fold, above the authored Sections.
    expect(out.indexOf('class="tlr-trust')).toBeGreaterThan(out.indexOf("tlr-sellable__offer"));
    expect(out.indexOf('class="tlr-trust')).toBeLessThan(out.indexOf(BLOCKS.__tlrRaw));
  });

  it("renders no strip markup at all when the shop has none, and captions alone without a mark", () => {
    const none = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS, trustStrip: [] });
    expect(none).not.toContain("tlr-trust");
    const noMark = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS, trustStrip: strip, siteIconMark: null });
    expect(noMark).toContain("tlr-trust__caption");
    expect(noMark).not.toContain("tlr-trust__mark");
  });
});

describe("an event's booking panel (BACKLOG-0558, N1)", () => {
  const out = () =>
    buildSellableBody({ html, read: eventRead, blocksHtml: BLOCKS, title: "Hollis Brand Quartet", siteTimezone: "America/New_York" });

  it("reads the night, when, the price per seat, Seats, then Buy now, in that order", () => {
    const page = out();
    const at = (s: string) => page.indexOf(s);
    expect(page).toContain('class="tlr-sellable__booking"');
    expect(at("Hollis Brand Quartet")).toBeGreaterThan(-1);
    expect(at("Hollis Brand Quartet")).toBeLessThan(at("tlr-sellable__when"));
    expect(at("tlr-sellable__when")).toBeLessThan(at("$35.00"));
    expect(at("$35.00")).toBeLessThan(at("per seat"));
    expect(at("per seat")).toBeLessThan(at(">Seats<"));
    expect(at(">Seats<")).toBeLessThan(at("Buy now"));
  });

  it("states the time once, in the panel, not again in the rail", () => {
    expect(out().match(/tlr-sellable__when/g)?.length).toBe(1);
  });

  it("leaves a good's fold as it was: no panel, no per seat, no Seats caption", () => {
    const page = buildSellableBody({ html, read: physical, blocksHtml: BLOCKS, title: "Tee" });
    expect(page).not.toContain("tlr-sellable__booking");
    expect(page).not.toContain("per seat");
    expect(page).not.toContain(">Seats<");
  });
});
