import { describe, expect, it } from "vitest";

import { DEFAULT_VIEW, type OrdersView } from "./orders-query";
import { emptyLine, pagerPages, receiptBadge } from "./orders-list";
import { ORDERS_WORDS as W } from "./orders-words";

const view = (over: Partial<OrdersView> = {}): OrdersView => ({
  ...DEFAULT_VIEW,
  ...over,
});

// S4 review #1 (v1.0.2): John's F-11 ruling, commit 0ba60735 — a site with no sending key is
// "not set up", never "failed". The list's badge says so; "Receipt failed" is a real failure only.
describe("receiptBadge", () => {
  it("names not_set_up as its own neutral state, never a failure", () => {
    expect(receiptBadge({ receipt_state: "not_set_up" })).toBe("Receipt not set up");
    expect(receiptBadge({ receipt_state: "not_set_up" })).not.toMatch(/failed/i);
  });

  it("keeps Receipt failed for a real failure, and draws nothing otherwise", () => {
    expect(receiptBadge({ receipt_state: "failed" })).toBe("Receipt failed");
    expect(receiptBadge({ receipt_state: "sent" })).toBeNull();
    expect(receiptBadge({ receipt_state: "not_sent" })).toBeNull();
  });
});

// S4 review #9 (PQ-5): a page past the end is not "Nothing is waiting to ship" — that would tell
// the owner the queue is empty when it is only this page that is.
describe("emptyLine", () => {
  it("a page past the end says so and offers page 1, whatever the view", () => {
    for (const v of [
      view({ page: 4 }),
      view({ page: 2, state: "all" }),
      view({ page: 3, q: "lee" }),
    ]) {
      expect(emptyLine(v)).toEqual({ text: W.noneOnPage, toFirst: true });
      expect(emptyLine(v).text).not.toBe(W.nothingToShip);
    }
  });

  it("page 1 keeps the honest empty states it had", () => {
    expect(emptyLine(view())).toEqual({
      text: W.nothingToShip,
      toFirst: false,
    });
    expect(emptyLine(view({ state: "fulfilled" }))).toEqual({
      text: W.noneHere,
      toFirst: false,
    });
    expect(emptyLine(view({ gift: true }))).toEqual({
      text: W.noMatch,
      toFirst: false,
    });
  });
});

describe("pagerPages: the pager stays while a page loads", () => {
  it("counts from the total once it is known", () => {
    expect(pagerPages(1, 120, 1)).toBe(3);
    expect(pagerPages(1, 0, 3)).toBe(1);
  });

  it("holds the last known count while the next page loads (total unknown)", () => {
    expect(pagerPages(2, null, 3)).toBe(3);
    expect(pagerPages(1, null, 1)).toBe(1);
  });

  it("never hides the way back from a page past the end", () => {
    expect(pagerPages(5, 3, 1)).toBe(5);
    expect(pagerPages(5, null, 1)).toBe(5);
  });
});
