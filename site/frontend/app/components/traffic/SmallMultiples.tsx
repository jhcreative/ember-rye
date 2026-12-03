import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { GROUPS } from "../../lib/traffic/classes";
import { bucketLabel, coverageNotes, tableColumnLabel } from "../../lib/traffic/format";
import type { RowView, TrafficView } from "../../lib/traffic/view-model";
import { Trend, TrendAxis } from "../primitives/Trend";
import s from "./traffic.module.scss";

// The hero (Jony §2): one labelled line per class, in a fixed order, in four named groups.
// Classes are never stacked into one total; every row is its own button (§8.2).
//
// THE TABLE IS ONE KEYSTROKE AWAY (§8.1, D-52). The section's first focusable element is a
// visible "Show as table" toggle; `T` anywhere inside the section presses it (WCAG 2.1.4: a
// character shortcut scoped to its component's focus, ignored in text inputs and with any
// modifier). Focus stays on the toggle and a polite live region says what changed.

const VIEW_KEY = "tlr-traffic-view";

// THE TABLE IS THE ONLY VIEW, FOR NOW (John, 2026-10-02: "make the table view the only view for
// now"). The chart and its toggle stay in this file behind this one switch, so bringing them back
// is a one-line change, not a rewrite. While it is on: no toggle, no `T` shortcut, the table always.
export const TABLE_ONLY = true;

function requestsWord(total: string): string {
  return total === "1" ? "request" : "requests";
}

function rowName(r: RowView): string {
  if (!r.hasSeries) return `${r.label}, no count yet.`;
  return `${r.label}, ${r.total} ${requestsWord(r.total)}, ${r.delta?.speech ?? ""}.`;
}

function isTextEntry(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return (
    el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)
  );
}

export function SmallMultiples({
  view,
  bucket,
  range,
  selected,
  onToggle,
  drawIn,
  tableOnly = TABLE_ONLY,
}: {
  view: TrafficView;
  bucket: "hour" | "day";
  range: string;
  selected: string | null;
  onToggle: (key: string) => void;
  drawIn: boolean;
  /** TABLE_ONLY by default; the chart's tests (and its return) pass `false`. */
  tableOnly?: boolean;
}) {
  const [asTable, setAsTable] = useState(false);
  const [announce, setAnnounce] = useState("");
  const headId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const headRef = useRef<HTMLHeadingElement>(null);

  // The viewer's last choice, restored after hydration (the server renders the default view).
  // Storage can throw (private mode, blocked site data); the page is whole without it.
  useEffect(() => {
    try {
      if (window.localStorage.getItem(VIEW_KEY) === "table") setAsTable(true);
    } catch {
      /* no storage: the chart is the default */
    }
  }, []);

  const toggle = () => {
    const next = !asTable;
    setAsTable(next);
    setAnnounce(
      next
        ? `Showing traffic as a table, ${view.rows.length} rows`
        : "Showing traffic as a chart",
    );
    try {
      window.localStorage.setItem(VIEW_KEY, next ? "table" : "chart");
    } catch {
      /* the toggle still works for this visit */
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (tableOnly) return;
    if (e.key !== "t" || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return;
    if (isTextEntry(e.target)) return;
    e.preventDefault();
    toggle();
  };

  const selectedRow = view.rows.find((r) => r.key === selected) ?? null;
  // "Clear filter" removes itself (S6): hand focus to the row it un-presses first, so the reader
  // stays on the thing they just changed (or on the toggle, when the rows are showing as a table).
  const clearFilter = (key: string) => {
    const row = sectionRef.current?.querySelector<HTMLElement>(
      `button[data-class="${key}"]`,
    );
    // With the table as the only view there is no row button and no toggle: the region's heading
    // takes the focus, never <body> (WCAG 2.4.3; Cesar DOD-3, 2026-10-02).
    (row ?? toggleRef.current ?? headRef.current)?.focus();
    onToggle(key);
  };
  const reference = view.rows.find((r) => r.hasSeries);
  const notes = reference
    ? coverageNotes(reference.buckets, bucket, view.drawn)
    : [];

  return (
    <section
      ref={sectionRef}
      className={s.multiples}
      aria-labelledby={headId}
      onKeyDown={onKeyDown}
    >
      {/* Table-only (John, 2026-10-02: no "What reached your site" line): no header row at all —
          an empty row still drew its edge-to-edge hairline, and its bleed overflowed a 320px phone
          (Tier 3, reflow). The heading stays, for the region's name, visually hidden. */}
      {tableOnly ? (
        <h2 id={headId} ref={headRef} tabIndex={-1} className={s.vh}>
          What reached your site · Source: server log
        </h2>
      ) : (
        <div className={s.sectionHead}>
          <h2 id={headId} ref={headRef} tabIndex={-1} className={s.eyebrow}>
            What reached your site · Source: server log
          </h2>
          <button
            ref={toggleRef}
            type="button"
            className={s.toggle}
            aria-keyshortcuts="t"
            onClick={toggle}
          >
            {asTable ? "Show as chart" : "Show as table"}
          </button>
        </div>
      )}
      <p className={s.vh} aria-live="polite">
        {announce}
      </p>

      {tableOnly || asTable ? (
        <TrafficTable view={view} bucket={bucket} range={range} />
      ) : (
        <>
          {GROUPS.map((g) => {
            const rows = view.rows.filter((r) => r.group === g.key);
            if (rows.length === 0) return null;
            const gid = `${headId}-${g.key}`;
            return (
              <section key={g.key} className={s.group} aria-labelledby={gid}>
                <h3 id={gid} className={s.groupEyebrow}>
                  {g.label}
                </h3>
                <ul className={s.rows}>
                  {rows.map((r) => (
                    <li key={r.key}>
                      <Row
                        row={r}
                        n={view.n}
                        pressed={r.key === selected}
                        onToggle={onToggle}
                        drawIn={drawIn}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          {/* The shared time axis, in the rows' own Trend frame (BACKLOG-0284). */}
          <div className={s.axis} aria-hidden="true">
            <span className={s.axisTicks}>
              <TrendAxis
                times={view.times}
                bucket={bucket}
                formatTime={(t) => bucketLabel(t, bucket, view.times.length)}
              />
            </span>
            <span className={s.utc}>UTC</span>
          </div>
          {notes.map((n) => (
            <p key={n} className={s.coverage}>
              {n}
            </p>
          ))}
        </>
      )}

      <p className={s.filtered} aria-live="polite">
        {selectedRow ? (
          <>
            Filtered to &quot;{selectedRow.label}&quot;.{" "}
            <button
              type="button"
              className={s.linkButton}
              onClick={() => clearFilter(selectedRow.key)}
            >
              Clear filter
            </button>
          </>
        ) : null}
      </p>
    </section>
  );
}

function Row({
  row,
  n,
  pressed,
  onToggle,
  drawIn,
}: {
  row: RowView;
  n: number;
  pressed: boolean;
  onToggle: (key: string) => void;
  drawIn: boolean;
}) {
  const descId = useId();
  return (
    <>
      <button
        type="button"
        className={row.ink === "subtle" ? `${s.row} ${s.subtle}` : s.row}
        data-class={row.key}
        aria-pressed={pressed}
        aria-label={rowName(row)}
        aria-describedby={descId}
        onClick={() => onToggle(row.key)}
      >
        <span className={s.name}>
          <span className={s.label}>{row.label}</span>
          <span className={s.peak}>{row.peak}</span>
        </span>
        {/* Each kind keeps its OWN scale (D-8: the kinds differ 100×), and the Trend prints it. */}
        <span className={s.spark}>
          <Trend
            values={row.values}
            n={n}
            subtle={row.ink === "subtle"}
            drawIn={drawIn}
            live={row.live}
            liveKey={row.liveKey}
          />
        </span>
        <span className={s.total}>{row.total}</span>
        <span className={s.delta}>{row.delta?.text ?? ""}</span>
      </button>
      <span id={descId} className={s.vh}>
        {row.describe(pressed)}
      </span>
    </>
  );
}

/** §8.1's table equivalent: a semantic <table>, grouped like the chart; a missing record is an empty cell, never 0. */
function TrafficTable({
  view,
  bucket,
  range,
}: {
  view: TrafficView;
  bucket: "hour" | "day";
  range: string;
}) {
  const cols = view.times.slice(0, view.drawn);
  const span = cols.length + 3;
  return (
    <div
      className={s.tableWrap}
      role="region"
      tabIndex={0}
      aria-label="Requests by kind, as a table"
    >
      {/* A declared matrix exception to BACKLOG-0268, like the crawl matrix: kind × time, the
          table form of the chart. Its columns are the time axis, so it can't stack; its first
          column pins while the buckets scroll. */}
      <table className={s.table} data-tlr-table-exception="matrix">
        {/* Read by a screen reader as the table's name; not shown (John, 2026-10-02). */}
        <caption className={s.vh}>
          Requests by kind, {range}, by {bucket} (UTC). Source: server log.
        </caption>
        <thead>
          <tr>
            <th scope="col">Kind</th>
            {cols.map((t) => (
              <th key={t} scope="col">
                {tableColumnLabel(t, bucket)}
              </th>
            ))}
            <th scope="col">Total</th>
            <th scope="col">Change from previous</th>
          </tr>
        </thead>
        {GROUPS.map((g) => {
          const rows = view.rows.filter((r) => r.group === g.key);
          if (rows.length === 0) return null;
          return (
            <tbody key={g.key}>
              <tr>
                <th scope="rowgroup" colSpan={span}>
                  {g.label}
                </th>
              </tr>
              {rows.map((r) => (
                <tr key={r.key}>
                  <th scope="row">{r.label}</th>
                  {cols.map((t, i) => {
                    const c = r.buckets[i]?.count;
                    return (
                      <td key={t}>
                        {/* Empty is EMPTY (John, 2026-10-02: "get rid of all that wasted 'no
                            record' ink"). Still never a 0: a counted zero prints "0", and a cell
                            with no record says so to a screen reader only. */}
                        {c === undefined || c === null ? (
                          <span className={s.vh}>no record</span>
                        ) : (
                          c.toLocaleString("en-US")
                        )}
                      </td>
                    );
                  })}
                  <td>{r.total}</td>
                  <td>{r.delta?.text ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
