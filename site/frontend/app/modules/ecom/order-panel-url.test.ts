import { describe, expect, it } from "vitest";

import { openOrderId, withOrder, withoutOrder } from "./order-panel-url";
import { paramsForView, viewFromParams } from "./orders-query";

// BACKLOG-0323, John's 2026-10-03 amendment: the open order is the URL (`?order=<id>`), so a deep
// link opens its panel, Back closes it, and the view's filters ride along untouched.

const ID = "6f1c1a52-1111-4222-8333-944455556666";

describe("openOrderId", () => {
  it("reads a well-formed order id", () => {
    expect(openOrderId(new URLSearchParams(`state=all&order=${ID}`))).toBe(ID);
  });
  it("refuses anything that is not a UUID, so the id never steers the fetch path", () => {
    for (const bad of ["", "abc", "../orders.csv", `${ID}/refund`, `${ID}?x=1`])
      expect(openOrderId(new URLSearchParams({ order: bad })), bad).toBeNull();
    expect(openOrderId(new URLSearchParams("state=all"))).toBeNull();
  });
});

describe("withOrder / withoutOrder", () => {
  it("adds and drops only `order`, keeping the view's params in place", () => {
    const view = new URLSearchParams("state=all&q=Dayton&page=2");
    const opened = withOrder(view, ID);
    expect(opened.toString()).toBe(`state=all&q=Dayton&page=2&order=${ID}`);
    expect(viewFromParams(opened)).toEqual(viewFromParams(view));
    expect(withoutOrder(opened).toString()).toBe("state=all&q=Dayton&page=2");
    expect(view.toString(), "never mutates its input").toBe("state=all&q=Dayton&page=2");
  });
  it("opening another order replaces the open one", () => {
    const other = "0a0b0c0d-1111-4222-8333-944455556666";
    expect(withOrder(new URLSearchParams(`order=${ID}`), other).getAll("order")).toEqual([other]);
  });
  it("a new view still drops the open order (paramsForView)", () => {
    expect(paramsForView(viewFromParams(new URLSearchParams()), withOrder(new URLSearchParams(), ID)).has("order")).toBe(false);
  });
});
