// A list's default order is newest first (ADR-0105 canon rule 5; John, 2026-10-01: "always make
// default sort with most recent item first like we did in images").
//
// The Images library gets there on the server (`ORDER BY created_at DESC`), and that stays the
// preferred mechanism when the list is an endpoint's only reader. This helper is for the lists
// whose endpoint has OTHER readers that need a different order (the Tags endpoint also feeds the
// public Tags block and the page editor's tag picker, alphabetically; the providers endpoint also
// feeds the public directory, by name), so the Workbench orders its own copy.
//
// Why ordering the ROWS and not a Table `initialState` sort: the Table's unsorted state is "the
// caller's order". Ordering the rows makes newest first that unsorted state, the way the Images
// library and every server-ordered list already are, so a column sort the reader picks still
// overrides it and the third header click (none) comes back to newest first, not to whatever the
// endpoint happened to return. An `initialState` sort would also need a visible "Added" column to
// sort on, which none of these lists has.

/** A copy of `rows`, newest first by `at(row)` (an ISO-8601 timestamp).
 *
 *  Stable: rows with the same instant keep their input order (the endpoint's own tiebreak).
 *  A row with no timestamp, or one that doesn't parse, goes last: an unknown age is not "new". */
export function newestFirst<T>(
  rows: readonly T[],
  at: (row: T) => string | null | undefined,
): T[] {
  const time = (row: T): number => {
    const raw = at(row);
    const t = raw ? Date.parse(raw) : NaN;
    return Number.isNaN(t) ? -Infinity : t;
  };
  return rows
    .map((row, index) => ({ row, index, t: time(row) }))
    .sort((a, b) => (a.t === b.t ? a.index - b.index : b.t - a.t))
    .map(({ row }) => row);
}
