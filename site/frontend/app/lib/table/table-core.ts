// Framework-agnostic table core — the shared engine behind every Tailor list view.
//
// PURE TypeScript: zero framework imports, zero DOM. This file is VENDORED
// identically into each generated client repo (React: app/lib/table/, Svelte:
// src/lib/table/) so the client owns every line — there is no third-party data
// grid dependency to patch or relicense (feedback: client-deliverable
// zero-dependency; convention: hand-rolled over hacked).
//
// The framework bindings (Table.tsx / Table.svelte) are THIN views over this
// module: every sort/filter/paginate/URL decision lives here, so behavior is
// identical across frameworks by construction rather than by discipline.
//
// Two modes, one core:
//   - client: the binding holds the full row array and calls deriveClientView()
//             to filter → sort → paginate in memory. Right for small lists.
//   - server: the binding holds only the current page (a ListEnvelope from the
//             API). The core's job shrinks to managing TableState and encoding
//             it into the URL; the loader forwards it to the backend, which does
//             the filtering/sorting/paging. Right for large lists.
// Mode is chosen explicitly per list (see DEFAULT_THRESHOLD) — it is never
// auto-detected, because you cannot measure a large set's size without fetching
// it, which is the very thing server mode exists to avoid.

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SortDir = "asc" | "desc";

/** Active sort. Single-column for v1; the encoding (`key:dir`) and the reducer
 *  generalize to a sort list later without changing the URL grammar. */
export interface SortState {
  key: string;
  dir: SortDir;
}

/** columnKey → filter value. "text" columns match as a case-insensitive
 *  substring; "select" columns match exactly. */
export type FilterState = Record<string, string>;

export type TableMode = "client" | "server";

export interface TableState {
  sort: SortState | null;
  filters: FilterState;
  /** 1-based page index. */
  page: number;
  /** Rows per page. 0 disables pagination (show all). */
  pageSize: number;
}

/** What a binding needs to render and operate one column.
 *
 *  `accessor` pulls the comparable/filterable value out of a row (defaults to
 *  `row[key]`). It is what makes sort and filter type-aware — numbers compare
 *  numerically, dates by their epoch — without the core ever knowing your row
 *  shape. `T` is the row type (typically a generated OpenAPI model). */
export interface ColumnDef<T> {
  key: string;
  header: string;
  /** A header is only clickable-to-sort when true. Default false. */
  sortable?: boolean;
  /** Filter affordance for this column. Default "none". */
  filter?: "text" | "select" | "none";
  /** The ORDER of a select filter's options (BACKLOG-0181 #3). "seen" — first-seen order,
   *  the default and right for a categorical column (a status, a feed name) whose order
   *  is the rows' own. "sorted" — numeric-aware ascending, for a column whose values have
   *  an order of their own (a star rating read 5, 3, 4 is a list nobody can scan). */
  filterOptions?: "seen" | "sorted";
  /** A MULTI-VALUED column's values for its `select` filter (BACKLOG-0212) — a post's tags. The
   *  options are each value once, and a row matches when ANY of its values is the choice. Without
   *  it the filter reads `accessor`, which for a list is one joined string ("events, podcast"),
   *  so the options would be combinations, not tags. Sort and search still read `accessor`. */
  filterValues?: (row: T) => readonly string[];
  accessor?: (row: T) => string | number | boolean | null | undefined;
  align?: "start" | "end" | "center";
}

/** Server-mode response shape. Mirrors backend `schemas/listing.py::ListEnvelope`.
 *  `total` is the FILTERED count (before pagination) so the pager can show the
 *  true number of pages. */
export interface ListEnvelope<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface ThresholdConfig {
  maxRows: number;
  maxBytes: number;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const DEFAULT_PAGE_SIZE = 50;

/** Client/server cutover, locked with John 2026-06-09: client-side is fine up to
 *  ~1.5k rows / ~256KB of JSON; beyond that a list should declare mode="server".
 *  This is GUIDANCE plus a dev-time guard (exceedsClientBudget) — not
 *  auto-detection. Each list picks its mode explicitly; the guard only warns when
 *  a client-mode list has outgrown the budget so it gets promoted before it lags
 *  on a mid-tier phone (perf budget, honest systems). */
export const DEFAULT_THRESHOLD: ThresholdConfig = { maxRows: 1500, maxBytes: 256_000 };

/** True when a client-mode list has outgrown its budget on either axis. Bindings
 *  call this after a client load and warn in dev so the list gets moved to server
 *  mode. Cheap and side-effect-free; the caller decides what to do. */
export function exceedsClientBudget(
  rowCount: number,
  payloadBytes: number,
  cfg: ThresholdConfig = DEFAULT_THRESHOLD,
): boolean {
  return rowCount > cfg.maxRows || payloadBytes > cfg.maxBytes;
}

// ---------------------------------------------------------------------------
// Pure data operations (client mode)
// ---------------------------------------------------------------------------

function valueOf<T>(row: T, col: ColumnDef<T>): unknown {
  return col.accessor ? col.accessor(row) : (row as Record<string, unknown>)[col.key];
}

/** The value(s) a `select` filter sees for one row: `filterValues` when the column is
 *  multi-valued, else the single accessor value. Empty/null values are not options. */
function selectValuesOf<T>(row: T, col: ColumnDef<T>): string[] {
  if (col.filterValues) return col.filterValues(row).filter((v) => v !== "");
  const v = valueOf(row, col);
  return v == null || v === "" ? [] : [String(v)];
}

/** Total order across mixed / nullish values.
 *
 *  Nulls and undefined sort LAST in ascending order — a missing value is not the
 *  "smallest" value, it's the absence of one, and burying it reads better than
 *  floating it to the top. Numbers compare by magnitude, booleans false<true,
 *  and everything else compares as a locale-aware, case-insensitive, numeric-
 *  aware string ("file2" before "file10", "apple" beside "Apple"). Equal keys
 *  return 0 so the caller can keep input order (a stable sort). */
function compareValues(a: unknown, b: unknown): number {
  const an = a === null || a === undefined;
  const bn = b === null || b === undefined;
  if (an && bn) return 0;
  if (an) return 1; // nulls last
  if (bn) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return (a ? 1 : 0) - (b ? 1 : 0);
  return String(a).localeCompare(String(b), undefined, { sensitivity: "base", numeric: true });
}

/** Sort a copy of `rows` by `sort`. A null sort, or a sort key with no matching
 *  column, returns the rows in input order. Stable: rows are decorated with their
 *  original index and ties break on that index, so equal rows never jitter
 *  between renders. */
export function applySort<T>(
  rows: readonly T[],
  sort: SortState | null,
  columns: readonly ColumnDef<T>[],
): T[] {
  if (!sort) return rows.slice();
  const col = columns.find((c) => c.key === sort.key);
  if (!col) return rows.slice();
  const dir = sort.dir === "desc" ? -1 : 1;
  return rows
    .map((row, i) => ({ row, i }))
    .sort((x, y) => {
      const c = compareValues(valueOf(x.row, col), valueOf(y.row, col));
      return c !== 0 ? c * dir : x.i - y.i;
    })
    .map((d) => d.row);
}

/** Keep rows matching every active filter (AND across columns). An empty/missing
 *  filter value, or a column declared filter:"none", is ignored. "select" filters
 *  match exactly; "text" filters match as a case-insensitive substring. */
export function applyFilter<T>(
  rows: readonly T[],
  filters: FilterState,
  columns: readonly ColumnDef<T>[],
): T[] {
  const active = Object.entries(filters).filter(([, v]) => v != null && v !== "");
  if (active.length === 0) return rows.slice();
  return rows.filter((row) =>
    active.every(([key, needle]) => {
      const col = columns.find((c) => c.key === key);
      if (!col || col.filter == null || col.filter === "none") return true;
      if (col.filter === "select" && col.filterValues) return selectValuesOf(row, col).includes(needle);
      const hay = valueOf(row, col);
      if (hay == null) return false;
      if (col.filter === "select") return String(hay) === needle;
      return String(hay).toLowerCase().includes(needle.toLowerCase());
    }),
  );
}

/** How many column filters carry a value — the toolbar's Filter badge (ECOM-REV-02). */
export function activeFilterCount(state: TableState): number {
  return Object.values(state.filters).filter((v) => v != null && v !== "").length;
}

/** Drop every column filter and return to page 1 — the toolbar's "Clear". Closing the
 *  filter row is NOT this: closing is about screen room, clearing is the explicit act. */
export function clearFilters(state: TableState): TableState {
  return { ...state, filters: {}, page: 1 };
}

/** The option list for a `select` filter: the column's values across the FULL row set,
 *  de-duplicated, in first-seen order — the caller's natural order (a Status column reads
 *  Pending · Approved · Rejected · Imported as the rows introduce them), never re-sorted
 *  into something the rows do not say. Empty/null values are not options: "Any" is the
 *  select's own first choice, rendered by the view. */
export function distinctValues<T>(rows: readonly T[], col: ColumnDef<T>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    for (const s of selectValuesOf(row, col)) {
      if (seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
  }
  if (col.filterOptions === "sorted") {
    // Numeric-aware: "10" after "9", not after "1"; equal-looking strings by locale.
    out.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
  }
  return out;
}

/** A `select` filter's options WITH their row counts (BACKLOG-0186): the column's distinct
 *  values across the FULL row set (so a value never vanishes from the list because the
 *  current choice hid its rows), each counted over the CURRENT set — the rows that survive
 *  the search and every OTHER column's filter, this column's own excluded. A count of 0 is
 *  shown, not dropped: the option still exists; choosing it just yields no rows. Order and
 *  `filterOptions` follow `distinctValues`. */
export function distinctValuesWithCounts<T>(
  rows: readonly T[],
  col: ColumnDef<T>,
  filters: FilterState,
  columns: readonly ColumnDef<T>[],
  /** The rows the COUNTS are taken over (after the global search); defaults to `rows`. The
   *  option SET always comes from `rows` — the full set — so a value the search hides never
   *  vanishes from the list while its filter is still applied (Cesar's cold read). */
  currentRows: readonly T[] = rows,
): { value: string; count: number }[] {
  const others: FilterState = { ...filters, [col.key]: "" };
  const current = applyFilter(currentRows, others, columns);
  const counts = new Map<string, number>();
  for (const row of current) {
    for (const key of selectValuesOf(row, col)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return distinctValues(rows, col).map((value) => ({ value, count: counts.get(value) ?? 0 }));
}

/** Slice a copy of `rows` to the given 1-based page. pageSize <= 0 returns all. */
export function paginate<T>(rows: readonly T[], page: number, pageSize: number): T[] {
  if (pageSize <= 0) return rows.slice();
  const start = Math.max(0, (page - 1) * pageSize);
  return rows.slice(start, start + pageSize);
}

export interface ClientView<T> {
  visible: T[];
  /** Filtered row count (pre-pagination) — what the pager needs. */
  total: number;
  /** The page actually shown, after clamping into range. */
  page: number;
  pageCount: number;
}

/** The whole client-mode pipeline in one call: filter → sort → paginate.
 *
 *  `page` is clamped into [1, pageCount] so deleting the last row of the last
 *  page strands no one on an empty page — the view falls back to the new last
 *  page instead of showing nothing (honest systems). */
export function deriveClientView<T>(
  rows: readonly T[],
  state: TableState,
  columns: readonly ColumnDef<T>[],
): ClientView<T> {
  const filtered = applyFilter(rows, state.filters, columns);
  const sorted = applySort(filtered, state.sort, columns);
  const total = filtered.length;
  const pageCount = state.pageSize > 0 ? Math.max(1, Math.ceil(total / state.pageSize)) : 1;
  const page = Math.min(Math.max(1, state.page), pageCount);
  return { visible: paginate(sorted, page, state.pageSize), total, page, pageCount };
}

// ---------------------------------------------------------------------------
// State reducers
// ---------------------------------------------------------------------------

/** A zero-state for a fresh list. */
export function makeDefaultState(pageSize: number = DEFAULT_PAGE_SIZE): TableState {
  return { sort: null, filters: {}, page: 1, pageSize };
}

/** Header-click reducer. Clicking a new column sorts it ascending; clicking the
 *  active column flips asc↔desc. There is no tri-state "off": a table always has
 *  a defined order, which keeps SSR output deterministic between renders. */
export function toggleSort(current: SortState | null, key: string): SortState {
  if (current && current.key === key) {
    return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return { key, dir: "asc" };
}

// ---------------------------------------------------------------------------
// URL ⇄ state bridge (server mode, and shareable client state)
// ---------------------------------------------------------------------------
//
// Canonical encoding:  ?sort=<key>:<dir>&page=<n>&size=<m>&f_<col>=<value>
//
// Table state lives in the URL so links are shareable, the browser Back button
// restores prior views, and SSR loaders can read state before rendering. Filter
// params are namespaced `f_<col>` so they never collide with unrelated query
// params the route already uses (e.g. ?next= on a login redirect).

const FILTER_PREFIX = "f_";
const OWNED_KEYS = new Set(["sort", "page", "size"]);

/** Encode `state` into search params. Any params we own (sort/page/size/f_*) are
 *  cleared first so repeated toggles replace rather than accumulate; params we
 *  don't own (passed via `base`) are preserved untouched. Defaults are omitted
 *  from the URL (page 1, no sort) to keep links clean. */
export function tableStateToSearchParams(state: TableState, base?: URLSearchParams): URLSearchParams {
  const p = new URLSearchParams(base ? base.toString() : "");
  for (const k of [...p.keys()]) {
    if (OWNED_KEYS.has(k) || k.startsWith(FILTER_PREFIX)) p.delete(k);
  }
  if (state.sort) p.set("sort", `${state.sort.key}:${state.sort.dir}`);
  if (state.page > 1) p.set("page", String(state.page));
  if (state.pageSize > 0 && state.pageSize !== DEFAULT_PAGE_SIZE) p.set("size", String(state.pageSize));
  for (const [k, v] of Object.entries(state.filters)) {
    if (v != null && v !== "") p.set(FILTER_PREFIX + k, v);
  }
  return p;
}

/** Decode search params into TableState, falling back to `defaults` for anything
 *  absent or malformed. Never throws on bad input — a hand-edited URL degrades to
 *  the defaults rather than erroring. */
export function tableStateFromSearchParams(params: URLSearchParams, defaults: TableState): TableState {
  let sort: SortState | null = defaults.sort;
  const sortRaw = params.get("sort");
  if (sortRaw) {
    const [key, dir] = sortRaw.split(":");
    if (key) sort = { key, dir: dir === "desc" ? "desc" : "asc" };
  }
  const filters: FilterState = { ...defaults.filters };
  for (const [k, v] of params.entries()) {
    if (k.startsWith(FILTER_PREFIX) && v !== "") filters[k.slice(FILTER_PREFIX.length)] = v;
  }
  return {
    sort,
    filters,
    page: toPositiveInt(params.get("page"), defaults.page),
    pageSize: toPositiveInt(params.get("size"), defaults.pageSize),
  };
}

function toPositiveInt(raw: string | null, fallback: number): number {
  if (raw == null) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** The query a server-mode loader forwards to the backend list endpoint.
 *  `sort` is passed through as `key:dir`; the backend RE-VALIDATES it against its
 *  own column whitelist (core/listing.py) — this string is user-controlled and is
 *  never trusted to name a real or safe column. */
export interface ServerQuery {
  limit: number;
  offset: number;
  sort?: string;
  filters: FilterState;
}

/** Derive limit/offset (from page/pageSize) and pass sort/filters through.
 *  Mirrors backend `core/listing.py::ListQuery`. */
export function toServerQuery(state: TableState): ServerQuery {
  const limit = state.pageSize > 0 ? state.pageSize : DEFAULT_PAGE_SIZE;
  const offset = Math.max(0, (Math.max(1, state.page) - 1) * limit);
  const q: ServerQuery = { limit, offset, filters: state.filters };
  if (state.sort) q.sort = `${state.sort.key}:${state.sort.dir}`;
  return q;
}
