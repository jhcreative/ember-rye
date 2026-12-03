import { describe, expect, it } from "vitest";

import {
  CART_KEY,
  type CartLine,
  type CartStorage,
  addLine,
  cartCount,
  lineKey,
  loadCart,
  quantityAriaLabel,
  quantityLabel,
  removeLine,
  saveCart,
  setQty,
  subtotalCents,
} from "./cart-store";

// ECOM-FRESH-M3a. `frontend-react` has no jsdom and no component-test tooling, so the cart's
// logic lives here — pure, storage injected — and only the DOM wiring is left to the instance
// e2e. A rule of this repo, not a preference: logic not extracted to a pure module is testable
// ONLY through Docker.

function memoryStorage(seed?: string): CartStorage & { value: string | null } {
  return {
    value: seed ?? null,
    getItem(key: string) {
      return key === CART_KEY ? this.value : null;
    },
    setItem(key: string, v: string) {
      if (key === CART_KEY) this.value = v;
    },
  };
}

const shirt: Omit<CartLine, "qty"> = {
  page_id: "p-shirt",
  slug: "ember-tee",
  title: "Ember & Rye tee",
  sellable_kind: "physical_good",
  price_cents: 2800,
  price_display: "$28.00",
  variant: [],
  max_qty: 24,
};

const shirtSmall: Omit<CartLine, "qty"> = {
  ...shirt,
  variant: [{ key: "Size", value: "Small" }],
  max_qty: 3,
};

const shirtLarge: Omit<CartLine, "qty"> = {
  ...shirt,
  variant: [{ key: "Size", value: "Large" }],
  max_qty: 9,
};

const seat: Omit<CartLine, "qty"> = {
  page_id: "p-trio",
  slug: "marcus-bell-trio",
  title: "Marcus Bell Trio",
  sellable_kind: "event",
  price_cents: 3500,
  price_display: "$35.00",
  variant: [],
  max_qty: 50,
};

describe("lineKey", () => {
  it("is the page id alone when there are no variants", () => {
    expect(lineKey("p-shirt")).toBe("p-shirt");
    expect(lineKey("p-shirt", [])).toBe("p-shirt");
  });

  it("separates two variants of the same sellable", () => {
    const small = lineKey("p-shirt", [{ key: "Size", value: "Small" }]);
    const large = lineKey("p-shirt", [{ key: "Size", value: "Large" }]);
    expect(small).not.toBe(large);
  });

  it("keeps the author's option-set order rather than sorting it", () => {
    const a = lineKey("p", [
      { key: "Size", value: "S" },
      { key: "Colour", value: "Red" },
    ]);
    const b = lineKey("p", [
      { key: "Colour", value: "Red" },
      { key: "Size", value: "S" },
    ]);
    expect(a).not.toBe(b);
  });
});

describe("addLine", () => {
  it("merges the same sellable AND the same variant by quantity", () => {
    const lines = addLine(addLine([], shirt), shirt);
    expect(lines).toHaveLength(1);
    expect(lines[0].qty).toBe(2);
  });

  it("keeps two variants of one sellable as two lines — AC-M3a.09", () => {
    const lines = addLine(addLine([], shirtSmall), shirtLarge);
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => l.qty)).toEqual([1, 1]);
  });

  it("clamps to the stock cap rather than promising stock we do not have", () => {
    const lines = addLine([], shirtSmall, 99);
    expect(lines[0].qty).toBe(3);
  });

  it("treats a null cap as uncapped up to the ceiling", () => {
    const service = { ...shirt, max_qty: null };
    expect(addLine([], service, 500)[0].qty).toBe(99);
  });
});

describe("setQty / removeLine", () => {
  it("addresses a line by its variant key, not by page id", () => {
    let lines = addLine(addLine([], shirtSmall), shirtLarge);
    lines = setQty(
      lines,
      lineKey("p-shirt", [{ key: "Size", value: "Large" }]),
      4,
    );
    expect(lines[0].qty).toBe(1); // Small untouched
    expect(lines[1].qty).toBe(4);
  });

  it("removes only the addressed variant", () => {
    let lines = addLine(addLine([], shirtSmall), shirtLarge);
    lines = removeLine(
      lines,
      lineKey("p-shirt", [{ key: "Size", value: "Small" }]),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].variant[0].value).toBe("Large");
  });

  it("clamps a typed quantity to at least one", () => {
    const lines = setQty(addLine([], shirt), "p-shirt", 0);
    expect(lines[0].qty).toBe(1);
  });
});

describe("subtotalCents", () => {
  it("is integer arithmetic over available lines", () => {
    const lines = addLine(addLine([], shirt, 2), seat, 3);
    expect(subtotalCents(lines)).toBe(2800 * 2 + 3500 * 3);
    expect(Number.isInteger(subtotalCents(lines))).toBe(true);
  });

  it("counts an unavailable line as nothing, and says so in the count too", () => {
    const lines = addLine([], shirt, 2).map((l) => ({
      ...l,
      unavailable: true,
    }));
    expect(subtotalCents(lines)).toBe(0);
    expect(cartCount(lines)).toBe(0);
  });
});

describe("quantityLabel", () => {
  it("says seats for an event and items for a good — AC-M3a.03", () => {
    expect(quantityLabel({ ...seat, qty: 2 })).toBe("2 seats");
    expect(quantityLabel({ ...seat, qty: 1 })).toBe("1 seat");
    expect(quantityLabel({ ...shirt, qty: 2 })).toBe("2 items");
  });
});

describe("loadCart", () => {
  it("survives a reload — AC-M3a.06", () => {
    const storage = memoryStorage();
    saveCart(storage, addLine([], shirtSmall, 2));
    const reloaded = loadCart(memoryStorage(storage.value ?? undefined));
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0].qty).toBe(2);
    expect(reloaded[0].variant).toEqual([{ key: "Size", value: "Small" }]);
  });

  it("is an empty cart on corrupt storage, never a throw", () => {
    expect(loadCart(memoryStorage("{not json"))).toEqual([]);
    expect(loadCart(memoryStorage('{"nope":1}'))).toEqual([]);
    expect(loadCart(memoryStorage())).toEqual([]);
  });

  it("normalises a pre-variant cart so no consumer needs a guard", () => {
    const legacy = JSON.stringify([
      { page_id: "p", slug: "s", title: "t", price_cents: 100, qty: 1 },
    ]);
    expect(loadCart(memoryStorage(legacy))[0].variant).toEqual([]);
  });

  it("drops a mangled line but keeps the good ones", () => {
    const mixed = JSON.stringify([
      { page_id: "p", qty: 1, price_cents: 100 },
      { page_id: 7, qty: "two" },
    ]);
    expect(loadCart(memoryStorage(mixed))).toHaveLength(1);
  });
});


describe("quantityAriaLabel (one form for the product box and the cart stepper, PQ-34)", () => {
  it("names the unit in plain words, with no dash and no count", () => {
    expect(quantityAriaLabel("event")).toBe("Quantity of seats");
    expect(quantityAriaLabel("service")).toBe("Quantity of bookings");
    expect(quantityAriaLabel("physical_good")).toBe("Quantity of items");
    for (const k of ["event", "service", "physical_good"] as const) {
      expect(quantityAriaLabel(k)).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
