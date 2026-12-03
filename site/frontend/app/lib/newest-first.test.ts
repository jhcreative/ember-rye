import { describe, expect, it } from "vitest";

import { newestFirst } from "./newest-first";

// ADR-0105 canon rule 5: a list's default order is newest first. The Workbench lists whose
// endpoint has other readers (Tags, Providers, the providers' Services) order their own copy
// with this; the endpoint's order (by name) is the one it must NOT keep.

interface Row {
  name: string;
  created_at?: string | null;
}

const at = (r: Row) => r.created_at;

describe("newestFirst", () => {
  it("puts the most recently created row first, whatever order the endpoint returned", () => {
    // The endpoints return these by name: Apple, Mango, Zebra.
    const byName: Row[] = [
      { name: "Apple", created_at: "2026-09-01T10:00:00Z" },
      { name: "Mango", created_at: "2026-10-01T09:00:00Z" },
      { name: "Zebra", created_at: "2026-09-15T12:00:00+00:00" },
    ];
    expect(newestFirst(byName, at).map((r) => r.name)).toEqual([
      "Mango",
      "Zebra",
      "Apple",
    ]);
  });

  it("compares instants, not strings (an offset is honoured)", () => {
    const rows: Row[] = [
      { name: "utc", created_at: "2026-10-01T12:00:00Z" },
      // 08:30 at -05:00 is 13:30Z: the later instant, though its string sorts lower.
      { name: "offset", created_at: "2026-10-01T08:30:00-05:00" },
    ];
    expect(newestFirst(rows, at).map((r) => r.name)).toEqual(["offset", "utc"]);
  });

  it("keeps the input order for rows created at the same instant (stable)", () => {
    const same = "2026-10-01T00:00:00Z";
    const rows: Row[] = [
      { name: "b", created_at: same },
      { name: "a", created_at: same },
      { name: "new", created_at: "2026-10-02T00:00:00Z" },
      { name: "c", created_at: same },
    ];
    expect(newestFirst(rows, at).map((r) => r.name)).toEqual([
      "new",
      "b",
      "a",
      "c",
    ]);
  });

  it("puts a row with no timestamp, or an unreadable one, last", () => {
    const rows: Row[] = [
      { name: "none", created_at: null },
      { name: "garbage", created_at: "not a date" },
      { name: "dated", created_at: "2020-01-01T00:00:00Z" },
    ];
    expect(newestFirst(rows, at).map((r) => r.name)).toEqual([
      "dated",
      "none",
      "garbage",
    ]);
  });

  it("returns a copy and leaves the caller's array alone", () => {
    const rows: Row[] = [
      { name: "old", created_at: "2026-01-01T00:00:00Z" },
      { name: "new", created_at: "2026-02-01T00:00:00Z" },
    ];
    const out = newestFirst(rows, at);
    expect(out).not.toBe(rows);
    expect(rows.map((r) => r.name)).toEqual(["old", "new"]);
  });
});
