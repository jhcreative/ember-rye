import { describe, expect, it } from "vitest";

import { CHECKOUT_GIFT_WORDS, sentGift } from "./checkout-extras";
import { blockedCopy, doneCopy } from "./checkout-flow";

// S4 review #2 (v1.0.2, BACKLOG-0325): the done screen's gift claim comes from what the server
// RECORDED (`CheckoutResult.is_gift`), never from the box. A buyer can tick "This is a gift",
// then remove the parcel: the cart no longer ships, the body carries no card, and the order is
// not a gift. The box still reads ticked.

const base = {
  error: null,
  totalDisplay: "$38.00",
  number: "5E442B70",
  shippingName: "Margaret Lee",
  email: "ann@example.com",
  paidLine: "Thanks for shopping with us.",
  paidState: "paid",
};

describe("sentGift: the server's echo, not the drawer's box", () => {
  it("is true only when the recorded order is a gift", () => {
    expect(sentGift({ is_gift: true })).toBe(true);
    expect(sentGift({ is_gift: false })).toBe(false);
    // An older server sends no field: no card was promised, so none is claimed.
    expect(sentGift({})).toBe(false);
    expect(sentGift(null)).toBe(false);
    expect(sentGift(undefined)).toBe(false);
  });

  it("an order recorded without a card thanks the buyer by name and promises no card", () => {
    const ticked = { on: true }; // the box, still ticked after the parcel left the cart
    expect(ticked.on).toBe(true);
    const copy = doneCopy({ ...base, gift: sentGift({ is_gift: false }) });
    expect(copy.header).toBe("Thank you, Margaret");
    expect(copy.notes).not.toContain(CHECKOUT_GIFT_WORDS.done);
    expect(
      blockedCopy({
        shippingName: "Margaret Lee",
        error: null,
        gift: sentGift({ is_gift: false }),
      }).header,
    ).toBe("Hang on, Margaret");
  });

  it("a recorded gift still never thanks the buyer by the recipient's name", () => {
    const copy = doneCopy({ ...base, gift: sentGift({ is_gift: true }) });
    expect(copy.header).toBe("Thank you");
    expect(copy.notes[0]).toBe(CHECKOUT_GIFT_WORDS.done);
  });
});
