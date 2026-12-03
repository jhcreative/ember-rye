import { describe, expect, it } from "vitest";

import type { OfferRead } from "./ecom-api";
import {
  type VariantChoice,
  buyState,
  emptySelection,
  matchChoice,
  toChoices,
  valueIsAvailable,
} from "./variant-select";

// ECOM-FRESH-M2g. The selector's arithmetic, proven here because `frontend-react` has no
// jsdom; the markup itself is proven by the sellable-body tests and a cold instance.

function choice(
  values: string[],
  available: boolean,
  price = "$28.00",
): VariantChoice {
  return {
    values,
    price_cents: 2800,
    price_display: price,
    available,
    display: available ? null : "Out of stock",
    image: null,
  };
}

const ONE_SET = [choice(["Small"], false), choice(["Large"], true)];
const TWO_SETS = [
  choice(["Small", "Red"], false),
  choice(["Small", "Blue"], true),
  choice(["Large", "Red"], true),
  choice(["Large", "Blue"], false),
];

describe("toChoices", () => {
  it("flattens the OFFERS to what the page embeds — with each one's resolved cover", () => {
    const offers: OfferRead[] = [
      {
        options: [
          { key: "Size", value: "Small" },
          { key: "Colour", value: "Red" },
        ],
        price_cents: 3200,
        price_display: "$32.00",
        availability: { display: null, schema_org: "InStock" },
        image_media_id: "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b",
      },
    ];
    expect(toChoices(offers)).toEqual([
      {
        values: ["Small", "Red"],
        price_cents: 3200,
        price_display: "$32.00",
        available: true,
        display: null,
        image: "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b",
      },
    ]);
  });
});

describe("a value is gone only when EVERY combination of it is gone — AC-M2g.06", () => {
  it("is exact with one option set", () => {
    expect(valueIsAvailable(ONE_SET, 0, "Small")).toBe(false);
    expect(valueIsAvailable(ONE_SET, 0, "Large")).toBe(true);
  });

  it("does not strike out a size because one colour of it sold out", () => {
    // Small/Red is gone but Small/Blue is on the shelf. Marking Small unavailable would
    // hide a shirt the shop has.
    expect(valueIsAvailable(TWO_SETS, 0, "Small")).toBe(true);
    expect(valueIsAvailable(TWO_SETS, 1, "Red")).toBe(true);
  });

  it("strikes it out when every combination really is gone", () => {
    const allGone = [
      choice(["Small", "Red"], false),
      choice(["Small", "Blue"], false),
    ];
    expect(valueIsAvailable(allGone, 0, "Small")).toBe(false);
  });
});

describe("matchChoice", () => {
  it("is null while the selection is incomplete — never a guess", () => {
    expect(matchChoice(TWO_SETS, ["Small", null])).toBeNull();
    expect(matchChoice(TWO_SETS, [null, "Red"])).toBeNull();
  });

  it("finds the combination in the author's order", () => {
    expect(matchChoice(TWO_SETS, ["Large", "Red"])?.available).toBe(true);
    expect(matchChoice(TWO_SETS, ["Large", "Blue"])?.available).toBe(false);
  });

  it("is null for a combination that does not exist", () => {
    expect(matchChoice(TWO_SETS, ["Medium", "Red"])).toBeNull();
  });
});

describe("buyState", () => {
  it("leaves a variant-less sellable exactly as it was — AC-M2g.03", () => {
    expect(buyState([], [])).toEqual({
      enabled: true,
      priceDisplay: null,
      priceCents: null,
      note: null,
      image: null,
    });
  });

  it("waits, without scolding, while the buyer is still choosing", () => {
    const state = buyState(TWO_SETS, ["Small", null]);
    expect(state.enabled).toBe(false);
    expect(state.note).toBeNull();
  });

  it("prices the chosen combination and enables the control", () => {
    const priced = [choice(["Large"], true, "$32.00")];
    const state = buyState(priced, ["Large"]);
    expect(state).toEqual({
      enabled: true,
      priceDisplay: "$32.00",
      priceCents: 2800,
      note: null,
      image: null,
    });
  });

  it("carries the chosen selection's cover, and none while choosing — ECOM-VAR-01 R2", () => {
    const gold = { ...choice(["gold", '16"'], true, "$52.00"), image: "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b" };
    const silver = choice(["silver", '16"'], true);
    expect(buyState([gold, silver], ["gold", '16"']).image).toBe("6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b");
    expect(buyState([gold, silver], ["silver", '16"']).image).toBeNull();
    expect(buyState([gold, silver], ["gold", null]).image).toBeNull();
  });

  it("refuses a sold-out combination and says which one — AC-M2g.06", () => {
    const state = buyState(ONE_SET, ["Small"]);
    expect(state.enabled).toBe(false);
    expect(state.note).toBe("Out of stock");
  });
});

describe("emptySelection", () => {
  it("is one slot per option set, in author order", () => {
    expect(
      emptySelection([
        { key: "Size", values: ["Small"], counts: true, details: [] },
        { key: "Colour", values: ["Red"], counts: true, details: [] },
      ]),
    ).toEqual([null, null]);
  });
});
