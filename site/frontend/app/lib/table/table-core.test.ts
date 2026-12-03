import { describe, expect, it } from "vitest";

import {
  activeFilterCount,
  applyFilter,
  clearFilters,
  distinctValues,
  distinctValuesWithCounts,
  applySort,
  deriveClientView,
  exceedsClientBudget,
  makeDefaultState,
  paginate,
  tableStateFromSearchParams,
  tableStateToSearchParams,
  toggleSort,
  toServerQuery,
  type ColumnDef,
  type TableState,
} from "./table-core";

// This suite is the PARITY PROOF: table-core.ts is vendored identically into the
// React and Svelte templates, so the same spec runs in both and must pass in both
// — that is what guarantees a Tailor list behaves identically across frameworks.

interface Row {
  name: string;
  count: number;
  active: boolean;
  note: string | null;
}

const columns: ColumnDef<Row>[] = [
  { key: "name", header: "Name", sortable: true, filter: "text" },
  { key: "count", header: "Count", sortable: true },
  { key: "active", header: "Active", filter: "select" },
  { key: "note", header: "Note", sortable: true, filter: "text" },
];

const rows: Row[] = [
  { name: "Banana", count: 10, active: true, note: "yellow" },
  { name: "apple", count: 2, active: false, note: null },
  { name: "cherry", count: 2, active: true, note: "red" },
];

const names = (rs: Row[]) => rs.map((r) => r.name);

describe("applySort", () => {
  it("sorts numbers by magnitude, ascending", () => {
    expect(names(applySort(rows, { key: "count", dir: "asc" }, columns))).toEqual([
      "apple",
      "cherry",
      "Banana",
    ]);
  });

  it("sorts descending", () => {
    expect(names(applySort(rows, { key: "count", dir: "desc" }, columns))).toEqual([
      "Banana",
      "apple",
      "cherry",
    ]);
  });

  it("is stable — equal keys keep input order (no jitter)", () => {
    // apple and cherry both have count 2; apple precedes cherry in the input, so
    // it must precede in the output too, in both directions.
    expect(names(applySort(rows, { key: "count", dir: "asc" }, columns)).slice(0, 2)).toEqual([
      "apple",
      "cherry",
    ]);
  });

  it("compares strings case-insensitively", () => {
    expect(names(applySort(rows, { key: "name", dir: "asc" }, columns))).toEqual([
      "apple",
      "Banana",
      "cherry",
    ]);
  });

  it("orders strings numerically (file2 before file10)", () => {
    const fs: Row[] = [
      { name: "file10", count: 0, active: false, note: null },
      { name: "file2", count: 0, active: false, note: null },
    ];
    expect(names(applySort(fs, { key: "name", dir: "asc" }, columns))).toEqual(["file2", "file10"]);
  });

  it("sorts nulls last in ascending order", () => {
    // note: Banana=yellow, apple=null, cherry=red → red, yellow, then null.
    expect(names(applySort(rows, { key: "note", dir: "asc" }, columns))).toEqual([
      "cherry",
      "Banana",
      "apple",
    ]);
  });

  it("returns input order for an unknown sort key", () => {
    expect(names(applySort(rows, { key: "nope", dir: "asc" }, columns))).toEqual(names(rows));
  });

  it("returns a copy (not the original) when sort is null", () => {
    const out = applySort(rows, null, columns);
    expect(out).toEqual(rows);
    expect(out).not.toBe(rows);
  });
});

describe("applyFilter", () => {
  it("matches text columns as a case-insensitive substring", () => {
    expect(names(applyFilter(rows, { name: "AN" }, columns))).toEqual(["Banana"]);
  });

  it("matches select columns exactly", () => {
    expect(names(applyFilter(rows, { active: "true" }, columns))).toEqual(["Banana", "cherry"]);
  });

  it("ANDs multiple active filters", () => {
    expect(names(applyFilter(rows, { name: "a", active: "true" }, columns))).toEqual(["Banana"]);
  });

  it("drops rows whose filtered value is null", () => {
    expect(names(applyFilter(rows, { note: "e" }, columns))).toEqual(["Banana", "cherry"]);
  });

  it("ignores empty filter values and returns a copy", () => {
    const out = applyFilter(rows, { name: "" }, columns);
    expect(out).toEqual(rows);
    expect(out).not.toBe(rows);
  });
});

describe("paginate", () => {
  it("slices to the 1-based page", () => {
    expect(names(paginate(rows, 1, 2))).toEqual(["Banana", "apple"]);
    expect(names(paginate(rows, 2, 2))).toEqual(["cherry"]);
  });

  it("returns all rows when pageSize is 0", () => {
    expect(paginate(rows, 1, 0)).toHaveLength(3);
  });
});

describe("deriveClientView", () => {
  it("runs filter → sort → paginate and reports filtered total", () => {
    const state: TableState = { sort: { key: "count", dir: "asc" }, filters: {}, page: 1, pageSize: 2 };
    const view = deriveClientView(rows, state, columns);
    expect(names(view.visible)).toEqual(["apple", "cherry"]);
    expect(view.total).toBe(3);
    expect(view.pageCount).toBe(2);
  });

  it("clamps an out-of-range page to the last page (strands no one)", () => {
    const state: TableState = { sort: null, filters: {}, page: 99, pageSize: 2 };
    const view = deriveClientView(rows, state, columns);
    expect(view.page).toBe(2);
    expect(view.visible).toHaveLength(1);
  });
});

describe("toggleSort", () => {
  it("sorts a new column ascending", () => {
    expect(toggleSort(null, "name")).toEqual({ key: "name", dir: "asc" });
  });

  it("flips the active column asc↔desc", () => {
    expect(toggleSort({ key: "name", dir: "asc" }, "name")).toEqual({ key: "name", dir: "desc" });
    expect(toggleSort({ key: "name", dir: "desc" }, "name")).toEqual({ key: "name", dir: "asc" });
  });

  it("switches to a different column at ascending", () => {
    expect(toggleSort({ key: "name", dir: "desc" }, "count")).toEqual({ key: "count", dir: "asc" });
  });
});

describe("URL ⇄ state bridge", () => {
  const defaults = makeDefaultState();

  it("omits defaults to keep links clean", () => {
    expect(tableStateToSearchParams(defaults).toString()).toBe("");
  });

  it("round-trips sort, page, size, and namespaced filters", () => {
    const state: TableState = {
      sort: { key: "name", dir: "desc" },
      filters: { name: "foo" },
      page: 3,
      pageSize: 25,
    };
    const params = tableStateToSearchParams(state);
    expect(params.get("sort")).toBe("name:desc");
    expect(params.get("page")).toBe("3");
    expect(params.get("size")).toBe("25");
    expect(params.get("f_name")).toBe("foo");
    expect(tableStateFromSearchParams(params, defaults)).toEqual(state);
  });

  it("preserves foreign params it does not own", () => {
    const base = new URLSearchParams("next=/workbench");
    const params = tableStateToSearchParams({ ...defaults, page: 2 }, base);
    expect(params.get("next")).toBe("/workbench");
    expect(params.get("page")).toBe("2");
  });

  it("clears its own params on re-encode so toggles don't accumulate", () => {
    const base = new URLSearchParams("sort=old:asc&f_stale=x&page=9");
    const params = tableStateToSearchParams({ ...defaults, sort: { key: "name", dir: "asc" } }, base);
    expect(params.get("sort")).toBe("name:asc");
    expect(params.get("f_stale")).toBeNull();
    expect(params.get("page")).toBeNull();
  });

  it("degrades malformed input to defaults rather than throwing", () => {
    const params = new URLSearchParams("page=abc&size=-4");
    const state = tableStateFromSearchParams(params, defaults);
    expect(state.page).toBe(defaults.page);
    expect(state.pageSize).toBe(defaults.pageSize);
  });
});

describe("toServerQuery", () => {
  it("derives limit/offset from page/pageSize and passes sort through", () => {
    const state: TableState = { sort: { key: "name", dir: "asc" }, filters: { q: "x" }, page: 3, pageSize: 25 };
    expect(toServerQuery(state)).toEqual({ limit: 25, offset: 50, sort: "name:asc", filters: { q: "x" } });
  });
});

describe("exceedsClientBudget", () => {
  it("is false exactly at the threshold and true just past it", () => {
    expect(exceedsClientBudget(1500, 256_000)).toBe(false);
    expect(exceedsClientBudget(1501, 0)).toBe(true);
    expect(exceedsClientBudget(0, 256_001)).toBe(true);
  });
});

describe("filter helpers (ECOM-REV-02 — the toolbar Filter control)", () => {
  it("activeFilterCount counts only filters that carry a value", () => {
    const s = makeDefaultState();
    expect(activeFilterCount(s)).toBe(0);
    expect(activeFilterCount({ ...s, filters: { name: "a", active: "", note: undefined as unknown as string } })).toBe(1);
    expect(activeFilterCount({ ...s, filters: { name: "a", active: "true" } })).toBe(2);
  });
  it("clearFilters drops every filter and returns to page 1, touching nothing else", () => {
    const s: TableState = { ...makeDefaultState(), filters: { name: "a" }, page: 3, sort: { key: "name", dir: "asc" } };
    const c = clearFilters(s);
    expect(c.filters).toEqual({});
    expect(c.page).toBe(1);
    expect(c.sort).toEqual({ key: "name", dir: "asc" });
    expect(s.filters).toEqual({ name: "a" }); // pure — the input is not mutated
  });
  it("distinctValues keeps first-seen order, de-duplicates, and skips empties", () => {
    expect(distinctValues(rows, columns[2])).toEqual(["true", "false"]);
    const withNulls: Row[] = [
      { name: "x", count: 1, active: true, note: "b" },
      { name: "y", count: 1, active: true, note: null },
      { name: "z", count: 1, active: true, note: "a" },
      { name: "w", count: 1, active: true, note: "b" },
    ];
    expect(distinctValues(withNulls, columns[3])).toEqual(["b", "a"]);
    expect(distinctValues([], columns[3])).toEqual([]);
  });

  it("distinctValuesWithCounts counts over the CURRENT set, this column's own filter excluded — BACKLOG-0186 AC-.3", () => {
    const active = columns[2];
    // No other filter: the full set.
    expect(distinctValuesWithCounts(rows, active, {}, columns)).toEqual([
      { value: "true", count: 2 },
      { value: "false", count: 1 },
    ]);
    // Another column's filter narrows the counts; this column's own choice does NOT hide
    // the alternative (a value with no rows left stays listed at 0 — choosing it is honest).
    expect(distinctValuesWithCounts(rows, active, { name: "an", active: "false" }, columns)).toEqual([
      { value: "true", count: 1 }, // Banana
      { value: "false", count: 0 },
    ]);
    // The option SET is the FULL rows even when the current (searched) set hides a value — so a
    // still-applied filter never loses its option; its count is 0 over the current set.
    expect(
      distinctValuesWithCounts(rows, active, { active: "false" }, columns, [
        rows[0],
      ]),
    ).toEqual([
      { value: "true", count: 1 },
      { value: "false", count: 0 },
    ]);
    // The option ORDER is distinctValues' — sorted when the column asks.
    const stars = [{ count: 5 }, { count: 3 }, { count: 10 }, { count: 3 }];
    const col: ColumnDef<{ count: number }> = { key: "count", header: "Stars", filter: "select", filterOptions: "sorted" };
    expect(distinctValuesWithCounts(stars, col, {}, [col]).map((o) => `${o.value}:${o.count}`)).toEqual(["3:2", "5:1", "10:1"]);
  });

  it("distinctValues sorts numeric-aware when the column asks for it — BACKLOG-0181 #3", () => {
    // A star rating seen 5, 3, 10, 4 is a list nobody can scan in first-seen order.
    const stars = [{ count: 5 }, { count: 3 }, { count: 10 }, { count: 4 }, { count: 3 }];
    const col: ColumnDef<{ count: number }> = { key: "count", header: "Stars", filter: "select", filterOptions: "sorted" };
    expect(distinctValues(stars, col)).toEqual(["3", "4", "5", "10"]);
    // The default is unchanged: first-seen, for the categorical columns it was written for.
    expect(distinctValues(stars, { ...col, filterOptions: undefined })).toEqual(["5", "3", "10", "4"]);
  });
});

describe("multi-valued select filter (BACKLOG-0212 — a post's tags)", () => {
  type Post = { title: string; tags: string[] };
  const posts: Post[] = [
    { title: "A", tags: ["events", "podcast"] },
    { title: "B", tags: ["podcast"] },
    { title: "C", tags: [] },
    { title: "D", tags: ["science", "events"] },
  ];
  const tagsCol: ColumnDef<Post> = {
    key: "tags",
    header: "Tags",
    filter: "select",
    accessor: (p) => p.tags.join(", "),
    filterValues: (p) => p.tags,
  };

  it("offers each value once, first-seen, never a joined combination", () => {
    expect(distinctValues(posts, tagsCol)).toEqual(["events", "podcast", "science"]);
  });

  it("keeps every row that carries the chosen value, whatever else it carries", () => {
    const kept = applyFilter(posts, { tags: "events" }, [tagsCol]).map((p) => p.title);
    expect(kept).toEqual(["A", "D"]);
  });

  it("counts each row once per value it carries", () => {
    expect(distinctValuesWithCounts(posts, tagsCol, {}, [tagsCol])).toEqual([
      { value: "events", count: 2 },
      { value: "podcast", count: 2 },
      { value: "science", count: 1 },
    ]);
  });

  it("leaves a single-valued select filter exactly as it was", () => {
    const statusCol: ColumnDef<Post> = { key: "title", header: "T", filter: "select" };
    expect(applyFilter(posts, { title: "B" }, [statusCol]).map((p) => p.title)).toEqual(["B"]);
  });
});
