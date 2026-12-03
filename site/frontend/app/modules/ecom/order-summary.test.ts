import { describe, expect, it } from "vitest";

import type { CartLine } from "./cart-store";
import { orderSummaryLine } from "./order-summary";

const line = (p: Partial<CartLine>): CartLine =>
  ({
    page_id: "p",
    slug: "s",
    title: "Hollis Brand Quartet",
    sellable_kind: "event",
    price_cents: 3500,
    price_display: "$35.00",
    variant: [],
    qty: 2,
    max_qty: 50,
    ...p,
  }) as CartLine;

describe("the email step's order line (BACKLOG-0561)", () => {
  it("names one night, its seats and the total", () => {
    expect(orderSummaryLine([line({})])).toBe(
      "Hollis Brand Quartet, 2 seats · $70.00",
    );
    expect(orderSummaryLine([line({ qty: 1 })])).toBe(
      "Hollis Brand Quartet, 1 seat · $35.00",
    );
  });

  it("counts a mixed cart and says nothing for an empty one", () => {
    const tee = line({
      page_id: "t",
      slug: "tee",
      title: "Tee",
      sellable_kind: "physical_good",
      price_cents: 3000,
      price_display: "$30.00",
      qty: 1,
    });
    expect(orderSummaryLine([line({}), tee])).toBe("3 items · $100.00");
    expect(orderSummaryLine([])).toBe("");
    expect(orderSummaryLine([line({ unavailable: true })])).toBe("");
  });
});
