// The Commerce tab's form→wire serialization (ECOM-FRESH-M2d). Pure, so it tests without
// Docker — which is the ONLY way it gets tested at all: `frontend-react` has no jsdom and
// no testing-library, so UI logic that is not extracted is testable only through a browser.
//
// `toWrite` is where the facet-conditional contract is honoured on the client, so it is
// where the client-side half of AC-M2d.01/.02/.03 is proven.

import { describe, expect, it } from "vitest";

import { toWrite } from "./commerce-form";
import { stockLabel } from "./ecom-api";

type Form = Parameters<typeof toWrite>[0];

const BASE: Form = {
  sellable_kind: "physical_good",
  brand: "",
  gallery_name: "",
  addon_page_id: "",
  price: "19.99",
  currency: "USD",
  inventory_units: 3,
  sku: "",
  gtin: "",
  bookable: "",
  capacity: null,
  starts_at: "",
  ends_at: "",
  event_state: "",
};

describe("money is integer cents at the boundary", () => {
  it("converts the typed decimal exactly", () => {
    expect(toWrite(BASE)).toMatchObject({ price_cents: 1999 });
  });

  it("never drifts a cent across the whole minor-unit domain", () => {
    // The float trap: parseFloat("19.99") * 100 is 1998.9999999999998. String splitting
    // is why this holds for every value rather than most of them.
    for (let minor = 0; minor < 100; minor += 1) {
      const price = `19.${String(minor).padStart(2, "0")}`;
      expect(toWrite({ ...BASE, price })).toMatchObject({
        price_cents: 1900 + minor,
      });
    }
  });

  it("treats a trailing single decimal as tenths, not hundredths", () => {
    expect(toWrite({ ...BASE, price: "19.9" })).toMatchObject({
      price_cents: 1990,
    });
  });

  it("refuses a price it cannot represent rather than rounding it", () => {
    // Silently changing the number an author typed is worse than refusing it (PQ-5).
    for (const price of ["19.999", "abc", "-5", ""]) {
      expect(toWrite({ ...BASE, price })).toBeNull();
    }
  });
});

describe("facet-conditional serialization (AC-M2d.01)", () => {
  it("a service emits ONLY service fields", () => {
    const body = toWrite({
      ...BASE,
      sellable_kind: "service",
      bookable: "offered",
      // Stale physical values left in form state must NOT reach the wire — this is what
      // stops the client from sending a payload the union would 422.
      inventory_units: 7,
      sku: "RSB-01",
    });
    expect(body).toEqual({
      sellable_kind: "service",
      brand: null,
      price_cents: 1999,
      currency: "USD",
      // Always present, on every facet — a service has pictures too (ECOM-GAL-01). Null
      // here is the author's "None", not an unset field, which is why it is not pruned.
      gallery_name: null,
      addon_page_id: null,
      bookable: "offered",
    });
  });

  it("a physical good emits ONLY physical fields", () => {
    const body = toWrite({ ...BASE, bookable: "paused" });
    expect(body).not.toHaveProperty("bookable");
    expect(body).toMatchObject({
      sellable_kind: "physical_good",
      inventory_units: 3,
    });
  });
});

describe("incomplete work is never sent (PQ-21)", () => {
  it("a service with no bookable choice is incomplete", () => {
    expect(
      toWrite({ ...BASE, sellable_kind: "service", bookable: "" }),
    ).toBeNull();
  });

  it("a physical good with no inventory is incomplete", () => {
    expect(toWrite({ ...BASE, inventory_units: null })).toBeNull();
  });

});

describe("empty optionals are PRUNED, not sent blank", () => {
  it("omits sku/gtin when unset", () => {
    const body = toWrite(BASE);
    expect(body).not.toHaveProperty("sku");
    expect(body).not.toHaveProperty("gtin");
  });

  it("sends them when set, trimmed", () => {
    expect(toWrite({ ...BASE, sku: "  RSB-01  " })).toMatchObject({
      sku: "RSB-01",
    });
  });

  it("never sends a per-item shipping amount — shipping is per order (ecom08)", () => {
    expect(toWrite(BASE)).not.toHaveProperty("shipping_flat_cents");
  });

  it("brand is null when blank — an absence, not an empty string", () => {
    expect(toWrite({ ...BASE, brand: "   " })).toMatchObject({ brand: null });
  });

});

describe("the console's stock label answers the catalogue-scale question", () => {
  it("names an unconfigured page honestly rather than blank", () => {
    expect(stockLabel(null)).toBe("Not set up yet");
  });

  it("shows the BARE count even when the public page stays quiet", () => {
    // The page is quiet at comfortable stock (a health badge is noise for a visitor), but
    // the owner scanning a catalogue needs the number precisely then. Different audience,
    // different honest answer, one stored source. The column header already says "Stock",
    // so the count carries no words of its own (John, 2026-08-03).
    expect(
      stockLabel({
        page_id: "x",
        sellable_kind: "physical_good",
        brand: null,
        price_cents: 100,
        currency: "USD",
        price_display: "$1.00",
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
        inventory_units: 42,
        sku: null,
        gtin: null,
      }),
    ).toBe("42");
  });

  it("reads a plain dash for a service, which has no count to state", () => {
    expect(
      stockLabel({
        page_id: "x",
        sellable_kind: "service",
        brand: null,
        price_cents: 100,
        currency: "USD",
        price_display: "$1.00",
        availability: { display: "Unavailable", schema_org: "OutOfStock" },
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
        bookable: "paused",
      }),
    ).toBe("—");
  });
});

// ── ECOM-GAL-01 — the product gallery is a CHOICE, on every facet ─────────────────────
//
// The one field here that is sent as an explicit `null` rather than pruned when empty.
// Every other optional is omitted when unset (an unfilled sku must store as an honest
// absence), but "no product gallery" is an answer an author gives and takes back — and an
// omitted field would leave the previous name standing, making "None" a selection that
// silently does nothing.

describe("the product gallery choice", () => {
  it("rides EVERY facet, not just physical goods — pictures are not a facet", () => {
    expect(toWrite({ ...BASE, gallery_name: "studio" })).toMatchObject({
      gallery_name: "studio",
    });
    expect(
      toWrite({ ...BASE, sellable_kind: "service", bookable: "offered", gallery_name: "studio" }),
    ).toMatchObject({ gallery_name: "studio" });
    expect(
      toWrite({
        ...BASE,
        sellable_kind: "event",
        capacity: 10,
        starts_at: "2026-09-01T19:00",
        gallery_name: "studio",
      }),
    ).toMatchObject({ gallery_name: "studio" });
  });

  it("sends an explicit null for None, so a previous choice is CLEARED", () => {
    const body = toWrite({ ...BASE, gallery_name: "" });
    expect(body).toHaveProperty("gallery_name", null);
  });

  it("trims, so a stray space cannot become a name the backend refuses", () => {
    expect(toWrite({ ...BASE, gallery_name: "  studio  " })).toMatchObject({
      gallery_name: "studio",
    });
    expect(toWrite({ ...BASE, gallery_name: "   " })).toHaveProperty("gallery_name", null);
  });

  it("does not make a record incomplete — a sellable with no gallery still saves", () => {
    expect(toWrite({ ...BASE, gallery_name: "" })).not.toBeNull();
  });
});
