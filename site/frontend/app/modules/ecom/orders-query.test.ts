import { describe, expect, it } from "vitest";

import {
  DEFAULT_VIEW,
  apiQuery,
  browserTimeZone,
  csvHref,
  isDefaultView,
  isNarrowed,
  paramsForView,
  viewFromParams,
  withDates,
  type OrdersView,
} from "./orders-query";

// BACKLOG-0323 AC-17: the Orders view lives in the URL, and the API query is derived from it.

const view = (over: Partial<OrdersView> = {}): OrdersView => ({
  ...DEFAULT_VIEW,
  ...over,
});

describe("orders-query: the URL is the view", () => {
  it("an empty URL is To ship, page 1, no search, no dates", () => {
    expect(viewFromParams(new URLSearchParams())).toEqual({
      state: "paid",
      q: "",
      from: "",
      to: "",
      note: false,
      gift: false,
      page: 1,
    });
  });

  it("reads every filter, and All is its own value (never the default)", () => {
    expect(
      viewFromParams(
        new URLSearchParams(
          "state=all&q=Zzyzx&from=2026-09-01&to=2026-09-30&page=2",
        ),
      ),
    ).toEqual({
      state: "all",
      q: "Zzyzx",
      from: "2026-09-01",
      to: "2026-09-30",
      note: false,
      gift: false,
      page: 2,
    });
  });

  it("drops what it cannot honour instead of passing it on", () => {
    expect(
      viewFromParams(
        new URLSearchParams("state=pending_payment&from=30/09/2026&page=-3"),
      ),
    ).toEqual(DEFAULT_VIEW);
  });

  it("round-trips losslessly, omitting defaults and keeping unrelated params", () => {
    const views: OrdersView[] = [
      DEFAULT_VIEW,
      view({ state: "all" }),
      view({ state: "fulfilled", q: "a b&c=d", page: 3 }),
      view({ state: "refunded", from: "2026-01-01", to: "2026-01-31" }),
    ];
    for (const v of views) expect(viewFromParams(paramsForView(v))).toEqual(v);
    expect(paramsForView(DEFAULT_VIEW).toString()).toBe("");
    const kept = paramsForView(
      view({ q: "lee" }),
      new URLSearchParams("tab=x&order=abc&page=4"),
    );
    expect(kept.get("tab")).toBe("x");
    expect(kept.get("order")).toBeNull();
    expect(kept.get("page")).toBeNull();
    expect(kept.get("q")).toBe("lee");
  });

  it("Clear Filters shows only when the view differs from the default (the page is not a filter)", () => {
    expect(isDefaultView(DEFAULT_VIEW)).toBe(true);
    expect(isDefaultView(view({ page: 2 }))).toBe(true);
    expect(isDefaultView(view({ q: "  " }))).toBe(true);
    expect(isDefaultView(view({ state: "all" }))).toBe(false);
    expect(isDefaultView(view({ q: "lee" }))).toBe(false);
    expect(isDefaultView(view({ from: "2026-09-01" }))).toBe(false);
    expect(isDefaultView(view({ to: "2026-09-01" }))).toBe(false);
  });
});

describe("orders-query: the date range stays in order", () => {
  it("a From after To moves To; a To before From moves From; the page resets", () => {
    const v = view({ from: "2026-09-10", to: "2026-09-20", page: 2 });
    expect(withDates(v, { from: "2026-09-25" })).toEqual(
      view({ from: "2026-09-25", to: "2026-09-25" }),
    );
    expect(withDates(v, { to: "2026-09-01" })).toEqual(
      view({ from: "2026-09-01", to: "2026-09-01" }),
    );
    expect(withDates(v, { from: "2026-09-15" })).toEqual(
      view({ from: "2026-09-15", to: "2026-09-20" }),
    );
    expect(withDates(v, { to: "" })).toEqual(view({ from: "2026-09-10" }));
  });
});

describe("orders-query: the API query", () => {
  it("carries the browser's zone, the filters under their API names, and the page", () => {
    const q = new URLSearchParams(
      apiQuery(
        view({ q: " lee ", from: "2026-09-01", to: "2026-09-30", page: 2 }),
        50,
      ),
    );
    expect(q.get("tz")).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(q.get("tz")).toBe(browserTimeZone());
    expect(q.get("state")).toBe("paid");
    expect(q.get("q")).toBe("lee");
    expect(q.get("placed_from")).toBe("2026-09-01");
    expect(q.get("placed_to")).toBe("2026-09-30");
    expect(q.get("page")).toBe("2");
    expect(q.get("page_size")).toBe("50");
  });

  it("All sends no state, and a blank search sends no q", () => {
    const q = new URLSearchParams(apiQuery(view({ state: "all", q: " " }), 50));
    expect(q.has("state")).toBe(false);
    expect(q.has("q")).toBe(false);
    expect(q.has("placed_from")).toBe(false);
  });

  it("the CSV links carry the view's filters and no paging", () => {
    const v = view({
      state: "fulfilled",
      q: "lee",
      from: "2026-09-01",
      page: 3,
    });
    for (const kind of ["shipping", "books"] as const) {
      const href = csvHref(kind, v);
      const [path, query] = href.split("?");
      expect(path).toBe(
        kind === "shipping"
          ? "/api/modules/ecom/orders/shipping.csv"
          : "/api/modules/ecom/orders.csv",
      );
      const q = new URLSearchParams(query);
      expect(q.get("state")).toBe("fulfilled");
      expect(q.get("q")).toBe("lee");
      expect(q.get("placed_from")).toBe("2026-09-01");
      expect(q.has("page")).toBe(false);
      expect(q.has("page_size")).toBe(false);
    }
  });

  // S4 review #3: an href built during render is baked by SSR with the SERVER's zone, and
  // hydration does not patch an attribute. The zone is passed in, from state set after mount.
  it("the CSV links carry only the zone they are given, never one read during render", () => {
    for (const kind of ["shipping", "books"] as const) {
      const before = new URLSearchParams(csvHref(kind, view()).split("?")[1]);
      expect(before.has("tz")).toBe(false);
      const after = new URLSearchParams(
        csvHref(kind, view(), "America/Chicago").split("?")[1],
      );
      expect(after.get("tz")).toBe("America/Chicago");
    }
  });
});

// BACKLOG-0324 AC-13: "Has a note" is a server filter like the others, carried in the URL as
// `note=1` and sent to the list and both CSVs as `has_note=1`.
describe("orders-query: Has a note", () => {
  it("reads note=1 from the URL, and nothing else turns it on", () => {
    expect(viewFromParams(new URLSearchParams("note=1")).note).toBe(true);
    for (const off of ["", "note=0", "note=yes", "note="]) {
      expect(viewFromParams(new URLSearchParams(off)).note, off).toBe(false);
    }
  });

  it("round-trips, is a filter Clear Filters clears, and narrows the view", () => {
    const v = view({ note: true, state: "all" });
    expect(paramsForView(v).get("note")).toBe("1");
    expect(viewFromParams(paramsForView(v))).toEqual(v);
    expect(paramsForView(DEFAULT_VIEW).has("note")).toBe(false);
    expect(isDefaultView(view({ note: true }))).toBe(false);
    expect(isNarrowed(view({ note: true }))).toBe(true);
    expect(isNarrowed(DEFAULT_VIEW)).toBe(false);
    expect(paramsForView(v, new URLSearchParams("note=1")).get("note")).toBe(
      "1",
    );
    expect(
      paramsForView(DEFAULT_VIEW, new URLSearchParams("note=1")).has("note"),
    ).toBe(false);
  });

  it("sends has_note=1 to the list and both CSVs only when it is on", () => {
    const on = view({ note: true });
    expect(new URLSearchParams(apiQuery(on, 50)).get("has_note")).toBe("1");
    expect(
      new URLSearchParams(apiQuery(DEFAULT_VIEW, 50)).has("has_note"),
    ).toBe(false);
    for (const kind of ["shipping", "books"] as const) {
      const q = new URLSearchParams(csvHref(kind, on).split("?")[1]);
      expect(q.get("has_note")).toBe("1");
      const off = new URLSearchParams(
        csvHref(kind, DEFAULT_VIEW).split("?")[1],
      );
      expect(off.has("has_note")).toBe(false);
    }
  });
});

// BACKLOG-0325 AC-16: "Gift only" is a server filter like "Has a note", carried in the URL as
// `gift=1` and sent to the list and both CSVs as `gift=1`.
describe("orders-query: Gift only", () => {
  it("reads gift=1 from the URL, and nothing else turns it on", () => {
    expect(viewFromParams(new URLSearchParams("gift=1")).gift).toBe(true);
    for (const off of ["", "gift=0", "gift=yes", "gift="]) {
      expect(viewFromParams(new URLSearchParams(off)).gift, off).toBe(false);
    }
  });

  it("round-trips beside Has a note, is a filter Clear Filters clears, and narrows the view", () => {
    const v = view({ gift: true, note: true, state: "all" });
    const params = paramsForView(v);
    expect(params.get("gift")).toBe("1");
    expect(params.get("note")).toBe("1");
    expect(viewFromParams(params)).toEqual(v);
    expect(paramsForView(DEFAULT_VIEW).has("gift")).toBe(false);
    expect(isDefaultView(view({ gift: true }))).toBe(false);
    expect(isNarrowed(view({ gift: true }))).toBe(true);
    expect(
      paramsForView(DEFAULT_VIEW, new URLSearchParams("gift=1")).has("gift"),
    ).toBe(false);
  });

  it("sends gift=1 to the list and both CSVs only when it is on", () => {
    const on = view({ gift: true });
    expect(new URLSearchParams(apiQuery(on, 50)).get("gift")).toBe("1");
    expect(new URLSearchParams(apiQuery(DEFAULT_VIEW, 50)).has("gift")).toBe(
      false,
    );
    for (const kind of ["shipping", "books"] as const) {
      const q = new URLSearchParams(csvHref(kind, on).split("?")[1]);
      expect(q.get("gift")).toBe("1");
      const off = new URLSearchParams(
        csvHref(kind, DEFAULT_VIEW).split("?")[1],
      );
      expect(off.has("gift")).toBe(false);
    }
  });
});
