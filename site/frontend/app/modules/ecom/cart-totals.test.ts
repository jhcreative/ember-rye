// BACKLOG-0197 — the drawer's foot names WHY shipping is free. The rows are pure
// (`totalsRows`), so the reason wording is pinned here without a DOM.

import { describe, expect, it } from "vitest";

import { totalsRows } from "./cart-enhance";
import type { CheckoutResult } from "./ecom-api";

function result(over: Partial<CheckoutResult>): CheckoutResult {
  return {
    transaction_id: "t",
    number: "R-1",
    state: "pending",
    currency: "USD",
    subtotal_cents: 15_000,
    subtotal_display: "$150.00",
    shipping_cents: 0,
    shipping_display: "$0.00",
    tax_cents: 0,
    tax_display: null,
    discount_cents: 0,
    discount_display: null,
    coupon_code: null,
    shipping_waived: false,
    shipping_waived_reason: null,
    total_cents: 15_000,
    total_display: "$150.00",
    lines: [],
    paid_line: "Thank you.",
    greeting_name: null,
    shipping: null,
    ...over,
  } as CheckoutResult;
}

const shipping = (r: CheckoutResult) => totalsRows(r).find(([label]) => label === "Shipping")?.[1];

describe("the shipping row", () => {
  it("charged: the server's display", () => {
    expect(shipping(result({ shipping_cents: 500, shipping_display: "$5.00" }))).toBe("$5.00");
  });
  it("waived by the shop's free-over line: Free, no code named", () => {
    expect(shipping(result({ shipping_waived: true, shipping_waived_reason: "threshold" }))).toBe(
      "Free",
    );
  });
  it("waived by the buyer's code: Free with the code named", () => {
    expect(
      shipping(
        result({ shipping_waived: true, shipping_waived_reason: "coupon", coupon_code: "FREESHIP" }),
      ),
    ).toBe("Free (FREESHIP)");
  });
  it("nothing shipped (services only): the honest $0.00, never Free", () => {
    expect(shipping(result({}))).toBe("$0.00");
  });
});
