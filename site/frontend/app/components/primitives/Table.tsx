import { Fragment, useId, useMemo, useState, type CSSProperties, type ReactNode } from "react";

import {
  DEFAULT_PAGE_SIZE,
  activeFilterCount,
  clearFilters,
  deriveClientView,
  distinctValuesWithCounts,
  makeDefaultState,
  type ColumnDef,
  type SortState,
  type TableState,
} from "../../lib/table/table-core";
import { Badge } from "./Badge";
import { Pointer } from "./Pointer";
import { Select } from "./Select";
import styles from "./Table.module.scss";

// Table — the React binding over the framework-agnostic table-core. This is a
// A select filter past this many distinct values opens as type-to-narrow (BACKLOG-0186).
const AUTOCOMPLETE_FROM = 12;

// THIN view: every sort/filter/paginate decision lives in table-core.ts (which is
// vendored, owned by the client, and exhaustively unit-tested), so this file only
// holds React state and renders a semantic <table>. The Svelte binding is the
// same view over the same core; behavior matches by construction.
//
// CLIENT MODE (what this component does today): the caller hands it the full row
// array and the core filters → sorts → paginates in memory. Right for the small
// admin lists Tailor has now (pages, tags, authors). For a genuinely large list,
// the core already supports SERVER mode (tableStateToSearchParams / toServerQuery
// + backend core/listing.py); a server-mode variant would read a ListEnvelope
// from the loader and drive the URL instead of local state. Not wired until a
// real large list needs it (Rule of Three) — we don't ship the dead path.
//
// Semantic <table> output is deliberate (AEO): real <thead>/<tbody>, sortable
// headers as buttons with aria-sort, so crawlers and assistive tech read the data
// directly rather than through a virtualized div soup.

/** A core ColumnDef plus the one thing the framework-free core can't carry: a
 *  React cell renderer. Without `cell`, a cell renders the column's value as text
 *  (via `accessor`, falling back to `row[key]`); `cell` overrides for rich content
 *  — links, badges, per-row forms. */
/** Context handed to a cell renderer so a cell can react to the view state —
 *  notably, drop tree affordances (indentation, reorder) when a sort is active
 *  and the list is therefore flat, not grouped. */
export interface CellRenderContext {
  sorted: boolean;
}

export interface TableColumn<T> extends ColumnDef<T> {
  cell?: (row: T, ctx: CellRenderContext) => ReactNode;
  /** An affordance rendered BESIDE the first column's row-activate button, never inside it.
   *
   *  The first column's content is wrapped in a `<button>` (the second door to the row's
   *  primary action). Anything interactive returned from `cell` therefore lands INSIDE that
   *  button — `<button>` within `<button>`, which is invalid HTML, gives assistive tech an
   *  ambiguous target, and makes a Playwright role query resolve to two elements because the
   *  outer button inherits the inner one's accessible name.
   *
   *  That is not hypothetical: the Pages list's collapse disclosure (BACKLOG-0032) shipped
   *  nested for exactly one day, and the cold e2e is what found it — axe did not.
   *
   *  So a column that needs its own control puts it here. Rendered before the activate
   *  button, as a sibling. */
  leading?: (row: T, ctx: CellRenderContext) => ReactNode;
  /** Fixed column width (any CSS length/%) emitted into the <colgroup>. With
   *  `table-layout: fixed`, these — not the cell contents — decide column widths,
   *  so widths never shift when rows are filtered/sorted (no JS measurement, no
   *  absolute positioning). Omit on the one column that should absorb the slack. */
  width?: string;
  /** The column's FLOOR, set on its header cell. The table is `table-layout: auto` with a
   *  trailing 100% spacer (Table.module.scss), and under that a `<col>` width is only a hint
   *  the browser overrides with the content's width — measured on Users, 2026-09-30: a 351px
   *  `width` painted at 270. `min-width` on the cell is what auto layout honours (the lead
   *  column's 270px floor is the same rule). Use it when a column must be at least this wide
   *  whatever its content; a longer value still widens it. */
  minWidth?: string;
  /** The column's shape in the loading skeleton (BACKLOG-0451, PQ-33): a square `thumb`
   *  (`--tlr-skeleton-thumb`, 48px unless the console sets its own), a full `line`, a `short`
   *  one (a date, a badge, an Edit link), or `none`. Default `line`. */
  skeleton?: "thumb" | "line" | "short" | "none";
}

interface TableProps<T> {
  columns: TableColumn<T>[];
  /** The full row set (client mode owns all rows). */
  rows: T[];
  /** Stable per-row identity for React keys — must be unique and stable across
   *  re-sorts so row DOM (and any in-progress per-row form edits) is preserved. */
  rowKey: (row: T) => string;
  caption?: string;
  emptyMessage?: ReactNode;
  initialState?: Partial<TableState>;
  pageSize?: number;
  /** Show ONE global search box that filters across every column's display
   *  value (not the per-column filters). Right for "find my page" on a list a
   *  human scans, vs. the per-column `filter` affordance for a precise narrow. */
  searchable?: boolean;
  /** When set, render a live count block to the LEFT of the search bar: the number
   *  of rows currently in the list (after search + filters, before pagination) with
   *  this unit beneath it — "5 pages", "1 tag". Stays current with every keystroke.
   *  A plain string pluralizes with "s"; pass {one, other} for irregulars
   *  (e.g. {one: "entry", other: "entries"}). */
  countUnit?: string | { one: string; other: string };
  /** A custom action rendered to the RIGHT of the search box — an escape hatch. Prefer the
   *  standardized add control below; this stays for anything that isn't a plain "add". */
  toolbarAction?: ReactNode;
  /** Standardized "add" control (ADR-0031 policy): when `addLabel` + `onAdd` are set, the
   *  toolbar renders ONE consistent link-blue button reading "+<Label>" (always
   *  capitalized) — e.g. "+Tag", "+Feed". This is the add affordance for every admin list.
   *  `addDisabled` (+ optional `addDisabledTitle` tooltip) greys it out in place — e.g. a
   *  per-page cap — rather than swapping it for different chrome. Takes precedence over
   *  `toolbarAction` when both are set. */
  addLabel?: string;
  onAdd?: () => void;
  addDisabled?: boolean;
  addDisabledTitle?: string;
  /** Optional per-row expandable region (ADR-0031, AC-EDT01.07). When `expandedContent`
   *  is provided and a row's key equals `expandedKey`, a full-width panel opens in a
   *  spanning <tr> directly below that row, pushing the rows below it down. Base rows
   *  keep their fixed height (the scannable-list contract) — only this expansion grows.
   *  The consumer owns the expand toggle (rendered in a cell, carrying `aria-expanded`)
   *  and the `expandedKey` state; the Table only renders the panel. Reserved for
   *  compose/preview surfaces a SidePanel is too narrow to hold (e.g. the Feeds item
   *  composer) — NOT a general edit gesture (edit is the SidePanel). */
  expandedContent?: (row: T, ctx: CellRenderContext) => ReactNode;
  /** The rowKey currently expanded, or null (accordion: at most one open). Controlled
   *  by the consumer. Ignored unless `expandedContent` is set. */
  expandedKey?: string | null;
  /** Hide a row from the GROUPED view only — the default order, with no column sort and
   *  no search query. Used by the Pages list to collapse a pillar's children under it
   *  (BACKLOG-0032). The consumer owns the expansion state and the toggle; the Table only
   *  decides where hiding is legitimate.
   *
   *  WHY IT IS SCOPED TO THE GROUPED VIEW, and why the consumer must not pre-filter the
   *  rows it passes: a sort or a search is a FLAT operation over the whole list — the same
   *  contract the section headers and the child indent already follow — so a page hidden
   *  inside a collapsed pillar must still be findable by typing its name. Filtering before
   *  the Table sees it would make the search silently incomplete, which is a worse defect
   *  than the wall of rows this closes.
   *
   *  The count block keeps reporting the FULL list size while rows are hidden this way.
   *  A site with 26 pages showing 9 rows has 26 pages; collapsing is a display state, not
   *  a filter, and a count that moved would be reporting the furniture. */
  hiddenInGroupedView?: (row: T) => boolean;
  /** Policy (ADR-0031): the FIRST column's cell opens the row's primary action. When set,
   *  the primary-value cell is wrapped in a keyboard-operable button that calls this with
   *  the row — so clicking the name is a second door to the same edit the row's "Edit"
   *  control opens (Tags/Feeds → the edit SidePanel; Pages → the editor route). Omit on
   *  lists with no per-row primary action (e.g. Authors). */
  onRowActivate?: (row: T) => void;
  /** Group rows into sections IN THE CALLER'S NATURAL ORDER: a full-width,
   *  non-interactive header row is inserted whenever this returns a new label vs the
   *  previous row (return null for a row that carries no section header — e.g. a
   *  pinned home row above the first section). Sectioning is a default-order
   *  affordance only: an active column sort or a live search query is a FLAT
   *  operation, so headers are suppressed then. Section headers are NOT rows — they
   *  never sort, never count toward the total, and are never clickable. The caller
   *  must supply rows already grouped in section order (the header only detects the
   *  boundary; it does not reorder). */
  sectionOf?: (row: T) => string | null;
  /** The rows are on their way (BACKLOG-0451, PQ-33). The toolbar draws as usual and the body
   *  is `skeletonRows` rows in the columns' own shapes (`TableColumn.skeleton`) under a CSS
   *  ripple, hidden from assistive tech, while one visually hidden status line says what is
   *  loading. A load under 150ms never shows them (CSS delay, no timer); reduced motion keeps
   *  the shape and stops the ripple. The caller swaps in rows, its empty sentence or its error. */
  loading?: boolean;
  skeletonRows?: number;
}

/** A column's alignment and floor, handed to CSS as custom properties rather than as inline
 *  `text-align` / `min-width` (BACKLOG-0268). An inline declaration beats every stylesheet
 *  rule, so it would pin a right-aligned count and a 351px floor on a phone, where the row has
 *  stacked into one column and both must let go. As variables they are the default the
 *  stylesheet reads, and the stacked layout can decline them. */
function columnVars(align?: string, minWidth?: string): CSSProperties | undefined {
  if (!align && !minWidth) return undefined;
  const vars: Record<string, string> = {};
  if (align) vars["--tlr-cell-align"] = align;
  if (minWidth) vars["--tlr-col-min"] = minWidth;
  return vars as CSSProperties;
}

function displayValue<T>(row: T, col: ColumnDef<T>): string {
  const v = col.accessor ? col.accessor(row) : (row as Record<string, unknown>)[col.key];
  return v == null ? "" : String(v);
}

/** The unit caption for the count block — singular at exactly 1, else the plural. */
function countNoun(n: number, unit: string | { one: string; other: string }): string {
  if (typeof unit === "string") return n === 1 ? unit : `${unit}s`;
  return n === 1 ? unit.one : unit.other;
}

/** aria-sort value for a header: the WAI-ARIA token the screen reader announces. */
function ariaSort(state: TableState, key: string): "ascending" | "descending" | "none" {
  if (state.sort?.key !== key) return "none";
  return state.sort.dir === "asc" ? "ascending" : "descending";
}

export function Table<T>({
  columns,
  rows,
  rowKey,
  caption,
  emptyMessage = "Nothing here yet.",
  initialState,
  pageSize = DEFAULT_PAGE_SIZE,
  searchable = false,
  hiddenInGroupedView,
  countUnit,
  toolbarAction,
  addLabel,
  onAdd,
  addDisabled = false,
  addDisabledTitle,
  expandedContent,
  expandedKey = null,
  onRowActivate,
  sectionOf,
  loading = false,
  skeletonRows = 6,
}: TableProps<T>) {
  // The one standardized add affordance: "+<Label>", always capitalized (ADR-0031).
  const hasAdd = addLabel != null && onAdd != null;
  const addText = addLabel ? `+${addLabel.charAt(0).toUpperCase()}${addLabel.slice(1)}` : "";
  const [state, setState] = useState<TableState>(() => ({
    ...makeDefaultState(pageSize),
    ...initialState,
  }));
  const [query, setQuery] = useState("");
  // THE FILTER ROW IS TOGGLED, not permanent (John, 2026-09-18 — "a distinct control to
  // open/close column filter panels"). Closed by default: a list you scan should show rows,
  // not a second header of empty inputs. Open at mount when a filter is already active
  // (`initialState`), because an applied filter you cannot see is the fake-status defect
  // (PQ-5). Closing does NOT clear — the badge on the control keeps saying how many filters
  // still narrow the list; "Clear" is the explicit act.
  const [filtersOpen, setFiltersOpen] = useState(() => activeFilterCount(state) > 0);
  const filterRowId = useId();

  // Global search runs BEFORE the core pipeline: keep a row if any column's
  // display value contains the query. An empty/absent query is a pass-through, so
  // the caller's row order (e.g. a grouped tree) is preserved.
  // The GROUPED view: default order, no column sort, no search query. Both the section
  // headers and the collapse seam key off this one condition, so they can never disagree
  // about whether the list is currently a tree or a flat result set.
  const grouped = state.sort == null && query.trim() === "";
  // Collapse is applied HERE, ahead of search — which is safe precisely because `grouped`
  // is false the moment a query exists, so a hidden row is always searchable.
  const sourceRows = useMemo(
    () => (grouped && hiddenInGroupedView ? rows.filter((r) => !hiddenInGroupedView(r)) : rows),
    [rows, grouped, hiddenInGroupedView],
  );

  const searched = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!searchable || !q) return sourceRows;
    return sourceRows.filter((r) =>
      columns.some((c) => displayValue(r, c).toLowerCase().includes(q)),
    );
  }, [sourceRows, query, searchable, columns]);

  // The whole client pipeline, memoized on the inputs that change it. table-core
  // does the work; this component never sorts or filters by hand.
  const view = useMemo(() => deriveClientView(searched, state, columns), [searched, state, columns]);
  const hasFilters = columns.some((c) => c.filter && c.filter !== "none");
  const filterCount = activeFilterCount(state);

  /** The mark a filtered column carries on its header with the row CLOSED (BACKLOG-0186
   *  AC-.4): the chosen value, in the caption voice, so a narrowed table says so without
   *  the filter row taking screen room. Cleared with the filter. */
  const filterMark = (col: ColumnDef<T>) => {
    const value = state.filters[col.key];
    if (col.filter !== "select" || !value) return null;
    return (
      <span className={styles.filterMark} title={`Filtered by ${col.header}: ${value}`}>
        {value}
      </span>
    );
  };

  const filterSelect = (col: ColumnDef<T>) => {
    const counted = distinctValuesWithCounts(rows, col, state.filters, columns, searched);
    // Past this many values a scan-and-type list serves better than a dropdown (PQ-18);
    // the option count is the shape of the choice. Nathan, 2026-09-21.
    const long = counted.length > AUTOCOMPLETE_FROM;
    const options = counted.map(({ value, count }) => ({ value, label: value, hint: String(count) }));
    return (
      <Select
        variant="cell"
        label={`Filter by ${col.header}`}
        mode={long ? "autocomplete" : "select"}
        // select: "Any" is the value="" row the primitive prepends from the placeholder.
        // autocomplete: the placeholder is the type prompt, so "Any" is put in the list.
        placeholder={long ? "Search…" : "Any"}
        options={long ? [{ value: "", label: "Any" }, ...options] : options}
        value={state.filters[col.key] ?? ""}
        onChange={(next) => onFilter(col.key, next)}
      />
    );
  };
  const cellCtx: CellRenderContext = { sorted: state.sort != null };
  // Sectioning is a DEFAULT-ORDER affordance: a column sort or a search query is a
  // flat operation, so section headers are suppressed while either is active — the
  // same "sort flattens the grouped tree" contract the cell indent already follows.
  const sectioned = sectionOf != null && grouped;
  // Collapsed rows are hidden, not filtered out — so the count reports the real list size.
  const displayTotal = grouped && hiddenInGroupedView ? rows.length : view.total;

  // Sorting or filtering returns the user to page 1 — staying on page 5 of a
  // result set that just shrank to two rows would strand them (honest systems;
  // the core also clamps, this just makes the jump obvious).
  // THREE-STATE sort: none → asc → desc → none. The third click clears the sort
  // and returns to the caller's default order (for the pages list, the grouped
  // tree). Without the clear there'd be no way back to grouped.
  const onSort = (col: TableColumn<T>) => {
    if (!col.sortable) return;
    setState((s) => {
      let sort: SortState | null;
      if (s.sort?.key !== col.key) sort = { key: col.key, dir: "asc" };
      else if (s.sort.dir === "asc") sort = { key: col.key, dir: "desc" };
      else sort = null;
      return { ...s, sort, page: 1 };
    });
  };
  const onFilter = (key: string, value: string) => {
    setState((s) => ({ ...s, filters: { ...s.filters, [key]: value }, page: 1 }));
  };
  const goToPage = (page: number) => setState((s) => ({ ...s, page }));

  return (
    <div
      className={countUnit ? `${styles.wrap} ${styles.withCount}` : styles.wrap}
      aria-busy={loading || undefined}
    >
      {loading ? (
        <p role="status" className={styles.loadingStatus}>
          {countUnit ? `Loading ${countNoun(2, countUnit)}…` : "Loading…"}
        </p>
      ) : null}
      {searchable || countUnit || toolbarAction || hasAdd || hasFilters ? (
        <div className={styles.toolbar}>
          {countUnit ? (
            // Live, after-filter list size. aria-live so a screen reader hears the
            // count change as the user narrows the list; tabular-nums keeps the
            // label from shifting as digits change.
            // While loading the count would say "0 posts" about posts it hasn't seen (PQ-5): the
            // block keeps its room (PQ-12) and says nothing.
            <p className={loading ? `${styles.countBlock} ${styles.countWaiting}` : styles.countBlock} aria-live="polite">
              <span className={styles.countNum}>{displayTotal}</span>
              <span className={styles.countLabel}>{countNoun(displayTotal, countUnit)}</span>
            </p>
          ) : null}
          {searchable ? (
            <input
              type="search"
              className={styles.search}
              placeholder="Search…"
              aria-label={caption ? `Search ${caption}` : "Search"}
              value={query}
              onChange={(e) => {
                setQuery(e.currentTarget.value);
                setState((s) => ({ ...s, page: 1 }));
              }}
            />
          ) : null}
          {hasFilters ? (
            // The one control that opens/closes the column filters. A toggle button
            // (`aria-pressed`), named for what it does, pointing at the row it reveals
            // (`aria-controls`). The count badge is the honest part: it reports how many
            // filters narrow the list whether or not the row is showing.
            <span className={styles.filterControl}>
              <button
                type="button"
                className={`${styles.filterToggle} ${filtersOpen ? styles.filterToggleOpen : ""}`}
                aria-pressed={filtersOpen}
                aria-controls={filterRowId}
                aria-label={
                  filterCount > 0
                    ? `Filter columns, ${filterCount} active`
                    : "Filter columns"
                }
                onClick={() => setFiltersOpen((o) => !o)}
              >
                <svg
                  className={styles.filterGlyph}
                  viewBox="0 0 16 16"
                  width="14"
                  height="14"
                  aria-hidden="true"
                  focusable="false"
                >
                  {/* The funnel: a wide mouth narrowing to a spout — the one glyph every
                      list tool in the world uses for "narrow this". Stroke, not fill, at
                      the sort Pointer's weight so the two read as one family. */}
                  <path
                    d="M1.5 2.5h13L9.5 8.5v5l-3 1.5v-6.5z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>Filter</span>
                {filterCount > 0 ? (
                  <span className={styles.filterCount}>
                    <Badge status="amber">{filterCount}</Badge>
                  </span>
                ) : null}
              </button>
              {filterCount > 0 ? (
                <button
                  type="button"
                  className={styles.addAction}
                  onClick={() => setState((s) => clearFilters(s))}
                >
                  Clear
                </button>
              ) : null}
            </span>
          ) : null}
          {hasAdd ? (
            <button
              type="button"
              className={styles.addAction}
              onClick={onAdd}
              disabled={addDisabled}
              title={addDisabled ? addDisabledTitle : undefined}
            >
              {addText}
            </button>
          ) : toolbarAction ? (
            <div className={styles.toolbarAction}>{toolbarAction}</div>
          ) : null}
        </div>
      ) : null}
      <div className={styles.scroller}>
      {/* `data-tlr-table` names the primitive for the 390px guard (e2e/workbench-no-sideways-
          scroll.spec.ts). The explicit roles are for the phone: below the stacking width every
          part of the table is `display: block`, and browsers drop a table's implicit semantics
          when its parts stop being table boxes. The roles keep "table, row, cell" for a screen
          reader (BACKLOG-0268 AC-4); on a wide screen they restate what is already there. */}
      <table className={`${styles.table} tlr-admin-table`} data-tlr-table="" role="table">
        {caption ? <caption className={styles.caption}>{caption}</caption> : null}
        {/* Fixed-layout column widths: with `table-layout: fixed` the browser sizes
            columns from this <colgroup>, independent of content — so a filter that
            changes which rows show never reflows the columns. */}
        <colgroup>
          {columns.map((col) => (
            <col key={col.key} style={col.width ? { width: col.width } : undefined} />
          ))}
          {/* Trailing spacer: absorbs the slack so the real columns stay content-sized
              and flow from the left, while the box/row-rules stay full-width (PQ-15). */}
          <col className={styles.spacerCol} />
        </colgroup>
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((col) => {
              const sorted = ariaSort(state, col.key);
              return (
                <th
                  key={col.key}
                  role="columnheader"
                  aria-sort={col.sortable ? sorted : undefined}
                  // Stacked, a static header's words move onto every cell as its caption, so the
                  // header row keeps only the sort controls (the class hides the rest visually).
                  className={col.sortable ? undefined : styles.thStatic}
                  style={columnVars(col.align, col.minWidth)}
                >
                  {col.sortable ? (
                    <button type="button" className={styles.sortButton} onClick={() => onSort(col)}>
                      <span>{col.header}</span>
                      {filterMark(col)}
                      {/* Decorative (Pointer is aria-hidden) — the <th aria-sort> above
                          carries the state for assistive tech. Unsorted previews asc (up,
                          disabled); desc turns it down; the turn animates. */}
                      <Pointer
                        direction={sorted === "descending" ? "down" : "up"}
                        className={`${styles.sortPointer} ${sorted !== "none" ? styles.sortActive : ""}`}
                      />
                    </button>
                  ) : (
                    <>
                      {col.header}
                      {filterMark(col)}
                    </>
                  )}
                </th>
              );
            })}
            <th aria-hidden="true" className={styles.spacerCell} />
          </tr>
          {hasFilters ? (
            // Rendered whenever the table has filters and HIDDEN while closed, rather than
            // unmounted (BACKLOG-0181 #4): the toggle's `aria-controls` must name an element
            // that exists, or it names nothing (PQ-6). `hidden` on a <tr> takes it out of
            // both the layout and the accessibility tree.
            <tr className={styles.filterRow} id={filterRowId} hidden={!filtersOpen} role="row">
              {columns.map((col) => (
                <th
                  key={col.key}
                  // A filter cell holds a control, not a heading: `cell`, so the header row keeps the
                  // only column headers. (Stacked, its caption below is text, and as a header it read
                  // as a second "Status" column; Tier 3, 2026-09-30.)
                  role="cell"
                  // Stacked, a filter loses the column it sat under, so it carries its caption.
                  data-label={col.filter === "select" || col.filter === "text" ? col.header : undefined}
                >
                  {col.filter === "select" ? (
                    // OUR Select, in its cell variant (BACKLOG-0186) — the same portaled
                    // combobox every other choice in the workbench opens, not the browser's.
                    // The list is a FILTER, not a form field: "Any" first (the empty choice),
                    // each value with its count in the current set (search + the other
                    // columns' filters), and type-to-narrow once the distinct set is long.
                    filterSelect(col)
                  ) : col.filter === "text" ? (
                    <input
                      type="text"
                      className={styles.filterInput}
                      placeholder={`Filter ${col.header.toLowerCase()}…`}
                      aria-label={`Filter by ${col.header}`}
                      value={state.filters[col.key] ?? ""}
                      onChange={(e) => onFilter(col.key, e.currentTarget.value)}
                    />
                  ) : null}
                </th>
              ))}
              <th aria-hidden="true" className={styles.spacerCell} />
            </tr>
          ) : null}
        </thead>
        <tbody role="rowgroup">
          {loading ? (
            Array.from({ length: skeletonRows }, (_, i) => (
              <tr key={i} className={styles.skeletonRow} aria-hidden="true">
                {columns.map((col) => (
                  <td key={col.key}>
                    {col.skeleton === "none" ? null : (
                      <span className={`${styles.skeleton} ${styles[`skeleton-${col.skeleton ?? "line"}`]}`} />
                    )}
                  </td>
                ))}
                <td className={styles.spacerCell} />
              </tr>
            ))
          ) : view.visible.length === 0 ? (
            <tr role="row">
              <td colSpan={columns.length + 1} className={styles.empty} role="cell">
                {emptyMessage}
              </td>
            </tr>
          ) : (
            (() => {
              // Track the previous row's section so a header is emitted only at each
              // boundary (a header per group, not per row). Kept in a closure over the
              // map so it threads across iterations.
              let prevSection: string | null = null;
              return view.visible.map((row) => {
              const key = rowKey(row);
              // The expansion opens in its OWN spanning <tr> directly below the base
              // row (which stays fixed-height) — so growth is additive and the
              // scannable list above/below is undisturbed (ADR-0031).
              const isExpanded = expandedContent != null && expandedKey === key;
              const thisSection = sectioned ? sectionOf!(row) : null;
              const showSection = sectioned && thisSection !== null && thisSection !== prevSection;
              if (sectioned) prevSection = thisSection;
              return (
                <Fragment key={key}>
                  {showSection ? (
                    // Non-interactive group header spanning the full row (incl. the
                    // trailing spacer cell). Not a data row: it never sorts, never
                    // counts, and carries no click target (John's "no false clicks").
                    <tr className={styles.sectionRow} role="row">
                      <th
                        scope="colgroup"
                        colSpan={columns.length + 1}
                        className={styles.sectionHeader}
                      >
                        {thisSection}
                      </th>
                    </tr>
                  ) : null}
                  <tr className={isExpanded ? styles.rowExpanded : undefined} role="row">
                    {columns.map((col, colIndex) => {
                      // Fixed-layout cells clip overflow to one line (stable row height);
                      // the title makes the full value recoverable on hover so nothing is
                      // lost. Empty (e.g. an actions column with no accessor) → no title.
                      const text = displayValue(row, col);
                      const content = col.cell ? col.cell(row, cellCtx) : text;
                      // Policy (ADR-0031): clicking the FIRST column opens the row's primary
                      // action. Wrap its content in a keyboard-operable button — a second
                      // door to the same edit as the row's "Edit" control.
                      const activates = colIndex === 0 && onRowActivate != null;
                      // Sibling of the activate button, never a child of it — see `leading`.
                      const lead = colIndex === 0 && col.leading ? col.leading(row, cellCtx) : null;
                      return (
                        <td
                          key={col.key}
                          role="cell"
                          title={text || undefined}
                          // The caption a stacked cell shows above its value (BACKLOG-0268): its
                          // column's header. The lead cell is the row's own name and needs none.
                          data-label={colIndex > 0 && col.header ? col.header : undefined}
                          style={columnVars(col.align)}
                          className={lead ? styles.cellWithLead : undefined}
                        >
                          {lead}
                          {activates ? (
                            <button
                              type="button"
                              className={styles.rowActivate}
                              onClick={() => onRowActivate(row)}
                            >
                              {content}
                            </button>
                          ) : (
                            content
                          )}
                        </td>
                      );
                    })}
                    <td aria-hidden="true" className={styles.spacerCell} />
                  </tr>
                  {isExpanded ? (
                    <tr role="row">
                      <td colSpan={columns.length + 1} className={styles.expandCell} role="cell">
                        {expandedContent(row, cellCtx)}
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
              });
            })()
          )}
        </tbody>
      </table>
      </div>

      {!loading && view.pageCount > 1 ? (
        <nav className={styles.pager} aria-label="Pagination">
          <button
            type="button"
            className={styles.pageButton}
            onClick={() => goToPage(view.page - 1)}
            disabled={view.page <= 1}
          >
            Previous
          </button>
          <span className={styles.pageStatus}>
            Page {view.page} of {view.pageCount} · {view.total} total
          </span>
          <button
            type="button"
            className={styles.pageButton}
            onClick={() => goToPage(view.page + 1)}
            disabled={view.page >= view.pageCount}
          >
            Next
          </button>
        </nav>
      ) : null}
    </div>
  );
}
