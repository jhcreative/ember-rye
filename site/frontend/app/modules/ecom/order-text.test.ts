import { describe, expect, it } from "vitest";

import type { Order } from "./orders-api";
import { historyRows, moneyRows, orderText, stateWord, taxLabel } from "./order-text";

// BACKLOG-0323, John's 2026-10-03 amendment: "side panel opens with all info in readable and
// copy-pastable". Copy order writes ONE fixed plain-text summary, packing-oriented; the panel's
// money and history rows come from the same functions, so what is shown is what is copied.
// A field that is missing is absent, never "undefined" or an empty label (PQ-5).

const NOW = new Date("2026-10-03T12:00:00Z");
const TZ = "America/New_York";

function order(over: Partial<Order> = {}): Order {
  return {
    id: "6f1c1a52-1111-4222-8333-944455556666",
    number: "5E442B70",
    state: "paid",
    buyer_email: "ann@example.com",
    currency: "USD",
    subtotal_cents: 4800,
    discount_cents: 480,
    coupon_code: "SAVE10",
    shipping_cents: 500,
    shipping_waived: false,
    shipping_waived_reason: null,
    tax_cents: 313,
    amount_cents: 5133,
    amount_display: "$51.33",
    ship_name: "Ann Lee",
    ship_line1: "12 Elm St",
    ship_line2: "Apt 4",
    ship_city: "Dayton",
    ship_region: "OH",
    ship_postal_code: "45402",
    ship_country: "United States",
    created_at: "2026-09-30T18:50:00Z",
    updated_at: "2026-09-30T18:50:00Z",
    fulfilled_at: null,
    tracking_note: null,
    refunded_at: null,
    refund_note: null,
    receipt_sent_at: "2026-09-30T18:51:00Z",
    receipt_error: null,
    receipt_notice: null,
    receipt_state: "sent",
    buyer_note: "Please knock.\nLeave it by the side door.",
    is_gift: true,
    gift_message: "Happy birthday, Mo!\nLove, Ann",
    payment_ref: "60212345678",
    tax_lines: [{ state: "OH", rate_percent: "7.25", tax_cents: 313 }],
    lines: [
      {
        title: "Calm Tea",
        slug: "calm-tea",
        sellable_kind: "physical_good",
        quantity: 2,
        unit_price_cents: 1600,
        unit_price_display: "$16.00",
        line_total_display: "$32.00",
        variant: [{ key: "Size", value: "Small" }],
        sku: "CT-S",
      },
      {
        title: "Mug",
        slug: "mug",
        sellable_kind: "physical_good",
        quantity: 1,
        unit_price_cents: 1600,
        unit_price_display: "$16.00",
        line_total_display: "$16.00",
        variant: [],
        sku: null,
      },
    ],
    ...over,
  };
}

const opts = { shipsToCountry: "US", timeZone: TZ, now: NOW };

describe("orderText: the Copy order summary", () => {
  it("writes the whole order in packing order, in a fixed readable format", () => {
    expect(orderText(order(), opts)).toBe(
      [
        "Order 5E442B70 · To ship",
        "Placed: Sep 30, 2:50 PM",
        "",
        "Note from the buyer:",
        "Please knock.",
        "Leave it by the side door.",
        "",
        "Gift (write a card):",
        "Happy birthday, Mo!",
        "Love, Ann",
        "Leave prices and the receipt out of the box.",
        "",
        "Ship to:",
        "Ann Lee",
        "12 Elm St",
        "Apt 4",
        "Dayton, OH 45402",
        "",
        "Email: ann@example.com",
        "",
        "Items:",
        "2 × Calm Tea (Small) · SKU CT-S · $16.00 each · $32.00",
        "1 × Mug · $16.00 each · $16.00",
        "",
        "Subtotal: $48.00",
        "Discount (SAVE10): -$4.80",
        "Shipping: $5.00",
        "Tax (OH 7.25%): $3.13",
        "Total: $51.33",
        "",
        "Receipt: sent Sep 30, 2:51 PM",
        "Payment ID: 60212345678",
      ].join("\n"),
    );
  });

  it("leaves out every block and row the order does not have — never 'undefined', never a bare label", () => {
    const text = orderText(
      order({
        buyer_note: null,
        is_gift: false,
        gift_message: null,
        discount_cents: 0,
        coupon_code: null,
        tax_cents: 0,
        tax_lines: [],
        ship_name: null,
        ship_line1: null,
        ship_line2: null,
        ship_city: null,
        ship_region: null,
        ship_postal_code: null,
        ship_country: null,
        shipping_cents: 0,
        receipt_sent_at: null,
        receipt_state: "not_sent",
        payment_ref: null,
        lines: [{ ...order().lines[1], sellable_kind: "service" }],
        subtotal_cents: 1600,
        amount_display: "$16.00",
      }),
      opts,
    );
    expect(text).toBe(
      [
        "Order 5E442B70 · To ship",
        "Placed: Sep 30, 2:50 PM",
        "",
        "Email: ann@example.com",
        "",
        "Items:",
        "1 × Mug · $16.00 each · $16.00",
        "",
        "Subtotal: $16.00",
        "Total: $16.00",
      ].join("\n"),
    );
    expect(text).not.toMatch(/undefined|null|Note from|Gift|Ship to|Discount|Shipping|Tax|Receipt|Payment/);
  });

  it("carries the life after paid: shipped with tracking, refunded with its note, a receipt notice", () => {
    const text = orderText(
      order({
        state: "refunded",
        fulfilled_at: "2026-10-01T13:00:00Z",
        tracking_note: "USPS 9400 1234",
        refunded_at: "2026-10-02T14:00:00Z",
        refund_note: "Arrived damaged",
        receipt_state: "failed",
        receipt_notice: "The receipt could not be sent.",
      }),
      opts,
    );
    expect(text.split("\n")[0]).toBe("Order 5E442B70 · Refunded");
    expect(text).toContain(
      [
        "Shipped: Oct 1, 9:00 AM",
        "Tracking: USPS 9400 1234",
        "Refunded: Oct 2, 10:00 AM",
        "Refund note: Arrived damaged",
        "Receipt: The receipt could not be sent.",
      ].join("\n"),
    );
  });

  it("names a waived shipping by its reason", () => {
    const rows = moneyRows(order({ shipping_waived: true, shipping_waived_reason: "threshold", shipping_cents: 0 }));
    expect(rows).toContainEqual(["Shipping", "Free (over the line)"]);
    const coupon = moneyRows(order({ shipping_waived: true, shipping_waived_reason: "coupon" }));
    expect(coupon).toContainEqual(["Shipping", "Free (coupon)"]);
  });
});

describe("taxLabel", () => {
  it("names each state and rate that took tax, as charged", () => {
    expect(taxLabel([{ state: "OH", rate_percent: "7.25", tax_cents: 313 }])).toBe("Tax (OH 7.25%)");
    expect(
      taxLabel([
        { state: "OH", rate_percent: "7.25", tax_cents: 313 },
        { state: "KY", rate_percent: "6", tax_cents: 12 },
        { state: "IN", rate_percent: "7", tax_cents: 0 },
      ]),
    ).toBe("Tax (OH 7.25%, KY 6%)");
  });
  it("is plain Tax when the breakdown is absent (an order before ecom06)", () => {
    expect(taxLabel([])).toBe("Tax");
    expect(taxLabel(undefined)).toBe("Tax");
  });
});

describe("stateWord and historyRows", () => {
  it("reads the state in the filter's words", () => {
    expect(stateWord("paid")).toBe("To ship");
    expect(stateWord("fulfilled")).toBe("Shipped");
    expect(stateWord("refunded")).toBe("Refunded");
  });
  it("lists only the timestamps and notes the order has", () => {
    expect(historyRows(order({ receipt_state: "not_sent", receipt_sent_at: null, payment_ref: null }), TZ, NOW)).toEqual([]);
    expect(historyRows(order({ fulfilled_at: "2026-10-01T13:00:00Z" }), TZ, NOW)).toEqual([
      ["Shipped", "Oct 1, 9:00 AM"],
      ["Receipt", "sent Sep 30, 2:51 PM"],
      ["Payment ID", "60212345678"],
    ]);
  });
});
