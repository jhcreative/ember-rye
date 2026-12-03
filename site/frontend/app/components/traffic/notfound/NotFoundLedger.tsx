import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";

import { Badge } from "../../primitives/Badge";
import { formatAbsoluteDate } from "../../primitives/Date";
import { Panel } from "../../primitives/Panel";
import { Table, type TableColumn } from "../../primitives/Table";
import { useToast } from "../../primitives/Toast";
import { SectionError } from "../TrafficParts";
import { useFocusLanding } from "../focus";
import l from "../ledger.module.scss";
import s from "../traffic.module.scss";
import type { Result } from "../../../lib/traffic/api.server";
import { num } from "../../../lib/traffic/format";
import type { BrokenRow, NotFoundResponse, PublishedPage } from "../../../lib/traffic/ledger-types";
import { canRedirect, isPageShaped } from "../../../lib/traffic/page-shape";
import { internalHref } from "../../../lib/traffic/safe-href";
import { truncateMiddle } from "../../../lib/traffic/crawl";
import type { Period, TrafficClass } from "../../../lib/traffic/types";
import { MQ_MOBILE } from "../../../lib/breakpoints";

// "Pages that weren't there" (BACKLOG-0265 S4; Jony §4, D-33–D-37).
//
// HOSTILE STRINGS (Orly M-5 / O-8). Every path and referrer below was written by whoever sent
// the request. They render as React text only. A referrer becomes a link only when it is a path
// that resolves to this site's own origin (`internalHref`); a cross-origin referrer is an
// origin shown as text, never a link. No HTML sink exists in this folder.

// The panel is its own lazy chunk, fetched the first time an owner presses "Add redirect": most
// visits never do, and the route chunk has a budget (C-16: split, don't raise it). Once loaded
// it stays mounted, so the native <dialog> hands focus back to the button that opened it.
const AddRedirectPanel = lazy(() =>
  import("../redirect/AddRedirectPanel").then((m) => ({ default: m.AddRedirectPanel })),
);

// Any fixed origin works for "does this path stay on the origin it's resolved against".
const SELF = "https://site.invalid";

const PERIOD_PHRASE: Record<Period, string> = { today: "today", "7d": "last 7 days", "30d": "last 30 days" };

export function NotFoundLedger({
  result,
  period,
  selected,
  pages,
  onRetry,
  busy,
}: {
  result: Result<NotFoundResponse>;
  period: Period;
  selected: TrafficClass | null;
  pages: readonly PublishedPage[];
  onRetry: () => void;
  busy: boolean;
}) {
  const headId = useId();
  const toast = useToast();
  const [target, setTarget] = useState<string | null>(null);
  const [panelWanted, setPanelWanted] = useState(false);
  const openPanel = (path: string) => {
    setPanelWanted(true);
    setTarget(path);
  };
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());

  // The toast waits for the panel to close: Toast drops a non-error toast while a modal dialog
  // owns the screen, and the panel is one until its close effect (a child's, so it runs first)
  // has run.
  const [said, setSaid] = useState<string | null>(null);
  // Where focus lands after a save (S6). The dialog hands focus back to its opener, but a saved
  // row's opener is gone — the badge took its place — so without this the reader lands on <body>.
  // The badge takes focus instead (it reads "Redirect added"), and the next Tab carries on from
  // this row.
  const [landOn, setLandOn] = useState<string | null>(null);
  const badgeRef = useRef<HTMLSpanElement>(null);
  const onAdded = useCallback((from: string, to: string) => {
    setAdded((prev) => new Set(prev).add(from));
    setLandOn(from);
    setTarget(null);
    setSaid(`Redirect added. ${from} now goes to ${to}.`);
  }, []);
  useEffect(() => {
    if (target !== null || !said) return;
    badgeRef.current?.focus();
    toast({ message: said, tone: "success" });
    setSaid(null);
  }, [target, said, toast]);
  const headRef = useRef<HTMLHeadingElement>(null);
  useFocusLanding(headRef, result.ok);

  // §2.8: a class filter on either kind of 404 gives that column the full width; any other
  // class leaves the ledger whole and says it doesn't apply.
  const showBroken = selected !== "scanners";
  const showProbes = selected !== "broken";
  const note = selected && selected !== "broken" && selected !== "scanners";

  return (
    <section className={l.section} aria-labelledby={headId}>
      <div className={s.sectionHead}>
        <h2 id={headId} ref={headRef} tabIndex={-1} className={s.eyebrow}>
          Pages that weren&apos;t there · Source: server log
        </h2>
      </div>
      {note ? <p className={l.note}>This only covers pages that weren&apos;t there.</p> : null}
      {!result.ok ? (
        result.error.kind === "log_unavailable" ? (
          <p className={s.notice}>Nothing to list until the server keeps a record of its visits.</p>
        ) : (
          <SectionError reason={result.error.message} onRetry={onRetry} busy={busy} />
        )
      ) : (
        <div className={showBroken && showProbes ? l.ledger : `${l.ledger} ${l.one}`}>
          {showBroken ? (
            <Panel eyebrow={`Broken links people hit (${num(result.data.broken_total)})`}>
              <BrokenTable
                rows={result.data.broken}
                period={period}
                added={added}
                onAdd={openPanel}
                landOn={landOn}
                badgeRef={badgeRef}
              />
            </Panel>
          ) : null}
          {showProbes ? <Probes data={result.data} /> : null}
        </div>
      )}
      {panelWanted ? (
        <Suspense fallback={null}>
          <AddRedirectPanel from={target} pages={pages} onClose={() => setTarget(null)} onAdded={onAdded} />
        </Suspense>
      ) : null}
    </section>
  );
}

function BrokenTable({
  rows,
  period,
  added,
  onAdd,
  landOn,
  badgeRef,
}: {
  rows: BrokenRow[];
  period: Period;
  added: ReadonlySet<string>;
  onAdd: (path: string) => void;
  landOn: string | null;
  badgeRef: RefObject<HTMLSpanElement | null>;
}) {
  // §4.2 on a phone: only Path, Hits and a disclosure; Came from, the dates and the action move
  // into the row's expanded panel (ADR-0031's accordion), so "Add redirect" is never clipped off
  // the edge of a 390px screen. Decided after hydration; the server renders the desktop table.
  const [narrow, setNarrow] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (typeof window.matchMedia === "function") setNarrow(window.matchMedia(MQ_MOBILE).matches);
  }, []);

  const from = (r: BrokenRow) => {
    const href = r.referrer_kind === "internal" && r.top_referrer ? internalHref(r.top_referrer, SELF) : null;
    const text = r.top_referrer ? truncateMiddle(r.top_referrer, 32) : "—";
    return href ? (
      <a href={href} title={r.top_referrer ?? undefined}>
        {text}
      </a>
    ) : (
      <span title={r.top_referrer ?? undefined}>{text}</span>
    );
  };
  const fix = (r: BrokenRow) =>
    r.path === landOn ? (
      <span ref={badgeRef} tabIndex={-1}>
        <Badge status="green">Redirect added</Badge>
      </span>
    ) : r.redirect_exists || added.has(r.path) ? (
      <Badge status="green">Redirect added</Badge>
    ) : canRedirect(r.path) ? (
      <button type="button" className={s.linkButton} onClick={() => onAdd(r.path)}>
        Add redirect
      </button>
    ) : isPageShaped(r.path) ? (
      "—"
    ) : (
      "Needs a file"
    );

  const path: TableColumn<BrokenRow> = {
    key: "path",
    header: "Path",
    sortable: true,
    cell: (r) => <span title={r.path}>{truncateMiddle(r.path, narrow ? 24 : 40)}</span>,
  };
  const hits: TableColumn<BrokenRow> = {
    key: "count",
    header: "Hits",
    sortable: true,
    align: "end",
    width: "64px",
    accessor: (r) => r.count,
  };
  const date = (key: "first_seen" | "last_seen", header: string): TableColumn<BrokenRow> => ({
    key,
    header,
    sortable: true,
    width: "112px",
    accessor: (r) => Date.parse(r[key]),
    cell: (r) => formatAbsoluteDate(r[key]),
  });
  const columns: TableColumn<BrokenRow>[] = narrow
    ? [
        path,
        hits,
        {
          key: "more",
          header: "More",
          width: "56px",
          cell: (r) => (
            <button
              type="button"
              className={`${s.linkButton} ${l.more}`}
              aria-expanded={open === r.path}
              aria-label={`Details for ${r.path}`}
              onClick={() => setOpen(open === r.path ? null : r.path)}
            >
              {open === r.path ? "▾" : "▸"}
            </button>
          ),
        },
      ]
    : [
        path,
        hits,
        { key: "from", header: "Came from", accessor: (r) => r.top_referrer ?? "—", cell: from },
        date("first_seen", "First seen"),
        date("last_seen", "Last seen"),
        { key: "fix", header: "Fix", width: "132px", cell: fix },
      ];

  // §9.7's hint, said once under the table rather than squeezed into every file row's cell.
  const files = rows.some((r) => !isPageShaped(r.path) && !r.redirect_exists);
  return (
    <div className={l.broken}>
      <Table
        columns={columns}
        rows={rows}
        rowKey={(r) => r.path}
        caption={`Broken links people hit, ${PERIOD_PHRASE[period]}`}
        initialState={{ sort: { key: "count", dir: "desc" } }}
        pageSize={25}
        emptyMessage="No one hit a broken link in this period."
        expandedKey={narrow ? open : null}
        expandedContent={(r) => (
          <dl className={l.details}>
            <dt>Came from</dt>
            <dd>{from(r)}</dd>
            <dt>First seen</dt>
            <dd>{formatAbsoluteDate(r.first_seen)}</dd>
            <dt>Last seen</dt>
            <dd>{formatAbsoluteDate(r.last_seen)}</dd>
            <dt>Fix</dt>
            <dd>{fix(r)}</dd>
          </dl>
        )}
      />
      {files ? (
        <p className={l.hint}>
          Needs a file: this is a file, not a page. A redirect won&apos;t fix it; the file needs uploading.
        </p>
      ) : null}
    </div>
  );
}

/** D-37: one sentence and a native disclosure; one ink, no red. Reassurance, not a to-do. */
function Probes({ data }: { data: NotFoundResponse }) {
  return (
    <Panel eyebrow="Attack probes, held">
      {data.scanners_held_total === 0 ? (
        <p className={l.gap}>No attack probes in this period.</p>
      ) : (
        <>
          <p className={l.gap}>
            {num(data.scanners_held_total)} requests looked for weak spots and found nothing.
          </p>
          {data.scanner_top.length > 0 ? (
            <details className={s.why}>
              <summary>Show the top ten</summary>
              <ol className={l.probes}>
                {data.scanner_top.slice(0, 10).map((p) => (
                  <li key={p.rule_id}>
                    {p.label} — {num(p.count)}
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
        </>
      )}
    </Panel>
  );
}
