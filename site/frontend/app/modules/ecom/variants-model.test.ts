// The variants editor's rules (BACKLOG-0177) — the pure half, so vitest holds them; the
// component is Docker-only. What these lock down: the matrix is GENERATED from the sets
// (AC-M2g.08); a blank price inherits (AC-M2g.09); a counted facet needs every count
// (AC-M2g.10); the count reads as the rows' sum (AC-M2g.11); the write is the whole set in
// the author's order; the draft round-trips the AUTHORED halves of the read, not the resolved.
import { describe, expect, it } from "vitest";

import type { SellableRead } from "./ecom-api";
import {
  comboKey,
  combinations,
  countSum,
  draftFromRead,
  draftProblem,
  setCountsTo,
  setValueDetail,
  stockBehind,
  toDecorationsWrite,
  toVariantsWrite,
  type VariantsDraft,
} from "./variants-model";

const metal = { key: "metal", values: ["sterling silver", "gold vermeil"] };
const length = { key: "length", values: ['16"', '18"'] };

const twoSets = (rows: VariantsDraft["rows"] = {}): VariantsDraft => ({ sets: [metal, length], rows });

describe("combinations — the matrix is generated, first set outermost, author's order", () => {
  it("two sets of two make four rows in the author's order", () => {
    expect(combinations([metal, length])).toEqual([
      ["sterling silver", '16"'],
      ["sterling silver", '18"'],
      ["gold vermeil", '16"'],
      ["gold vermeil", '18"'],
    ]);
  });
  it("one set is a one-dimensional matrix; an empty or unnamed set contributes nothing", () => {
    expect(combinations([metal])).toEqual([["sterling silver"], ["gold vermeil"]]);
    expect(combinations([metal, { key: "length", values: [] }])).toEqual([["sterling silver"], ["gold vermeil"]]);
    expect(combinations([{ key: "", values: ["x"] }])).toEqual([]);
    expect(combinations([])).toEqual([]);
  });
});

describe("draftProblem — an incomplete set never reaches the backend (PQ-21)", () => {
  it("is null for a whole, counted matrix", () => {
    const rows: VariantsDraft["rows"] = {};
    for (const c of combinations([metal, length])) rows[comboKey(c)] = { price: "", count: 3 };
    expect(draftProblem(twoSets(rows), true)).toBeNull();
  });
  it("names the missing count on a counted facet and passes a service without counts", () => {
    const d = twoSets({ [comboKey(["sterling silver", '16"'])]: { price: "", count: 3 } });
    expect(draftProblem(d, true)).toMatch(/Give sterling silver · 18" a count/);
    expect(draftProblem(d, false)).toBeNull();
  });
  it("refuses a key with no values, values with no key, a third set, duplicates, and a non-price", () => {
    expect(draftProblem({ sets: [{ key: "metal", values: [] }], rows: {} }, false)).toMatch(/needs at least one value/);
    expect(draftProblem({ sets: [{ key: "", values: ["x"] }], rows: {} }, false)).toMatch(/Name the option set/);
    expect(draftProblem({ sets: [metal, length, { key: "gem", values: ["ruby"] }], rows: {} }, false)).toMatch(/at most two/);
    expect(draftProblem({ sets: [metal, { key: "Metal", values: ["x"] }], rows: {} }, false)).toMatch(/used twice/);
    expect(draftProblem({ sets: [{ key: "metal", values: ["a", "A"] }], rows: {} }, false)).toMatch(/listed twice/);
    const bad = { sets: [metal], rows: { [comboKey(["gold vermeil"])]: { price: "lots", count: null } } };
    expect(draftProblem(bad, false)).toMatch(/is not a price/);
  });
  it("an author with no sets has nothing wrong — the write is the empty set", () => {
    expect(draftProblem({ sets: [], rows: {} }, true)).toBeNull();
    expect(toVariantsWrite({ sets: [], rows: {} }, true)).toEqual([]);
  });
});

describe("toVariantsWrite — the whole set, blank price inherits, counts only when counted", () => {
  it("writes every combination with the authored numbers, in order", () => {
    const rows: VariantsDraft["rows"] = {
      [comboKey(["sterling silver", '16"'])]: { price: "", count: 5 },
      [comboKey(["sterling silver", '18"'])]: { price: "", count: 4 },
      [comboKey(["gold vermeil", '16"'])]: { price: "48.00", count: 2 },
      [comboKey(["gold vermeil", '18"'])]: { price: "52", count: 1 },
    };
    const w = toVariantsWrite(twoSets(rows), true);
    expect(w).toHaveLength(4);
    expect(w[0]).toEqual({
      option_1_key: "metal", option_1_value: "sterling silver",
      option_2_key: "length", option_2_value: '16"',
      price_cents: null, count_available: 5,
    });
    expect(w[2].price_cents).toBe(4800);
    expect(w[3].price_cents).toBe(5200);
    expect(w[3].count_available).toBe(1);
  });
  it("a service writes no counts even if the draft carries them", () => {
    const rows = { [comboKey(["sterling silver"])]: { price: "", count: 9 }, [comboKey(["gold vermeil"])]: { price: "", count: 9 } };
    for (const row of toVariantsWrite({ sets: [metal], rows }, false)) expect(row.count_available).toBeNull();
  });
  it("a value removed from a set drops its rows; re-adding starts blank (rows travel by combination)", () => {
    const rows = { [comboKey(["gold vermeil"])]: { price: "48.00", count: 2 } };
    const without = { sets: [{ key: "metal", values: ["sterling silver"] }], rows };
    expect(toVariantsWrite(without, true).map((r) => r.option_1_value)).toEqual(["sterling silver"]);
  });
});

describe("countSum and stockBehind — the sellable-level count is the rows' sum (AC-M2g.11)", () => {
  it("sums the counts of the generated rows, blank counting as nothing", () => {
    const rows = { [comboKey(["sterling silver", '16"'])]: { price: "", count: 5 }, [comboKey(["gold vermeil", '18"'])]: { price: "", count: 2 } };
    expect(countSum(twoSets(rows))).toBe(7);
    expect(countSum({ sets: [], rows: {} })).toBeNull();
  });
  it("says what stock a value's removal takes with it", () => {
    const rows = { [comboKey(["gold vermeil", '16"'])]: { price: "", count: 2 }, [comboKey(["gold vermeil", '18"'])]: { price: "", count: 1 }, [comboKey(["sterling silver", '16"'])]: { price: "", count: 9 } };
    expect(stockBehind(twoSets(rows), 0, "gold vermeil")).toBe(3);
    expect(stockBehind(twoSets(rows), 1, '16"')).toBe(11);
  });
});

describe("draftFromRead — the AUTHORED halves round-trip, not the resolved ones", () => {
  it("a row that inherits stays blank; a row with its own price shows it as typed money", () => {
    const read = {
      option_sets: [
        {
          key: "metal",
          values: ["sterling silver", "gold vermeil"],
          counts: true,
          details: [
            { value: "sterling silver", image_media_id: null, price_delta_cents: 0 },
            { value: "gold vermeil", image_media_id: null, price_delta_cents: 0 },
          ],
        },
      ],
      variants: [
        { options: [{ key: "metal", value: "sterling silver" }], price_cents: 4500, price_display: "$45.00", availability: { display: null, schema_org: "InStock" }, price_override_cents: null, count_available: 5 },
        { options: [{ key: "metal", value: "gold vermeil" }], price_cents: 4500, price_display: "$45.00", availability: { display: null, schema_org: "InStock" }, price_override_cents: 4500, count_available: 2 },
      ],
    } as unknown as SellableRead;
    const d = draftFromRead(read);
    expect(d.sets).toEqual([{ key: "metal", values: ["sterling silver", "gold vermeil"] }]);
    // Both resolve to $45.00 on the page; only the second WROTE it — the resolved price cannot tell them apart.
    expect(d.rows[comboKey(["sterling silver"])]).toEqual({ price: "", count: 5 });
    expect(d.rows[comboKey(["gold vermeil"])]).toEqual({ price: "45.00", count: 2 });
  });
});

// ECOM-VAR-01 — variations: a value's picture, and the price-only set.
const GOLD = "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const engraving = { key: "engraving", values: ["none", "initials"], counts: false, details: { initials: { image: null, delta: "10.00" } } };

describe("the price-only set (ECOM-VAR-01, 1b) — rides beside the matrix, never in it", () => {
  it("contributes no axis: the combinations are the counted set's alone", () => {
    expect(combinations([metal, engraving])).toEqual([["sterling silver"], ["gold vermeil"]]);
    expect(combinations([engraving])).toEqual([]);
  });
  it("counts as an option set against the cap of two", () => {
    expect(draftProblem({ sets: [metal, length, engraving], rows: {} }, false)).toMatch(/at most two/);
  });
  it("refuses a second price-only set and a non-money adjustment", () => {
    const second = { key: "wrap", values: ["gift"], counts: false };
    expect(draftProblem({ sets: [engraving, second], rows: {} }, false)).toMatch(/Only one option set/);
    const bad = { ...engraving, details: { initials: { image: null, delta: "ten" } } };
    expect(draftProblem({ sets: [bad], rows: {} }, false)).toMatch(/is not an adjustment/);
  });
  it("writes its values with their adjustments and names itself; counted rows are untouched", () => {
    const rows = { [comboKey(["sterling silver"])]: { price: "", count: 5 }, [comboKey(["gold vermeil"])]: { price: "52.00", count: 2 } };
    const draft = { sets: [metal, engraving], rows };
    expect(toVariantsWrite(draft, true)).toEqual([
      { option_1_key: "metal", option_1_value: "sterling silver", option_2_key: null, option_2_value: null, price_cents: null, count_available: 5 },
      { option_1_key: "metal", option_1_value: "gold vermeil", option_2_key: null, option_2_value: null, price_cents: 5200, count_available: 2 },
    ]);
    expect(toDecorationsWrite(draft)).toEqual({
      option_values: [
        { key: "engraving", value: "none", image_media_id: null, price_delta_cents: 0 },
        { key: "engraving", value: "initials", image_media_id: null, price_delta_cents: 1000 },
      ],
      price_only_key: "engraving",
    });
    expect(countSum(draft)).toBe(7);
  });
  it("can stand alone — no rows, a named price-only set", () => {
    const draft = { sets: [engraving], rows: {} };
    expect(draftProblem(draft, true)).toBeNull();
    expect(toVariantsWrite(draft, true)).toEqual([]);
    expect(toDecorationsWrite(draft).price_only_key).toBe("engraving");
  });
  it("stockBehind maps a draft index to its counted position when a price-only set comes first — cold review #4", () => {
    const size = { key: "size", values: ["M", "L"] };
    const rows = { [comboKey(["M"])]: { price: "", count: 4 }, [comboKey(["L"])]: { price: "", count: 6 } };
    const draft = { sets: [engraving, size], rows };
    expect(stockBehind(draft, 1, "M")).toBe(4);
    expect(stockBehind(draft, 1, "L")).toBe(6);
    // A price-only value has nothing behind it.
    expect(stockBehind(draft, 0, "initials")).toBe(0);
  });
  it("setCountsTo flips a set and drops what the other kind cannot carry", () => {
    const draft = { sets: [metal, engraving], rows: {} };
    const counted = setCountsTo(draft, 1, true);
    expect(counted.sets[1]).toEqual({ key: "engraving", values: ["none", "initials"] });
    const priceOnly = setCountsTo(draft, 0, false);
    expect(priceOnly.sets[0].counts).toBe(false);
    expect(combinations(priceOnly.sets)).toEqual([]);
  });
});

describe("a value's picture (ECOM-VAR-01, 1a) — set once per value, written only where set", () => {
  it("round-trips from the read: a pictured value keeps its id, an unpictured one has no detail", () => {
    const read = {
      option_sets: [
        { key: "metal", values: ["silver", "gold"], counts: true, details: [
          { value: "silver", image_media_id: null, price_delta_cents: 0 },
          { value: "gold", image_media_id: GOLD, price_delta_cents: 0 },
        ] },
        { key: "engraving", values: ["none", "initials"], counts: false, details: [
          { value: "none", image_media_id: null, price_delta_cents: 0 },
          { value: "initials", image_media_id: null, price_delta_cents: 1000 },
        ] },
      ],
      variants: [],
    } as unknown as SellableRead;
    const d = draftFromRead(read);
    expect(d.sets[0]).toEqual({ key: "metal", values: ["silver", "gold"], details: { gold: { image: GOLD, delta: "" } } });
    expect(d.sets[1]).toEqual({ key: "engraving", values: ["none", "initials"], counts: false, details: { initials: { image: null, delta: "10.00" } } });
  });
  it("writes a counted value only when it carries a picture, with a zero adjustment", () => {
    const pictured = { key: "metal", values: ["silver", "gold"], details: { gold: { image: GOLD, delta: "" } } };
    expect(toDecorationsWrite({ sets: [pictured], rows: {} })).toEqual({
      option_values: [{ key: "metal", value: "gold", image_media_id: GOLD, price_delta_cents: 0 }],
      price_only_key: null,
    });
  });
  it("setValueDetail sets and clears a picture; an all-blank detail is removed", () => {
    const draft = { sets: [metal], rows: {} };
    const withGold = setValueDetail(draft, 0, "gold vermeil", { image: GOLD });
    expect(withGold.sets[0].details).toEqual({ "gold vermeil": { image: GOLD, delta: "" } });
    const cleared = setValueDetail(withGold, 0, "gold vermeil", { image: null });
    expect(cleared.sets[0].details).toBeUndefined();
  });
});
