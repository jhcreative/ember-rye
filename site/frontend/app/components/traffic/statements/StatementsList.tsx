import { Link, useNavigate } from "react-router";

import { Table, type TableColumn } from "../../primitives/Table";
import { num } from "../../../lib/traffic/format";
import {
  closedOnShort,
  csvHref,
  isMonth,
  monthName,
  nextStatementLine,
  noStatementsLine,
  statementHref,
} from "../../../lib/traffic/months";
import type { StatementListResponse, StatementSummary } from "../../../lib/traffic/statement-types";
import s from "../traffic.module.scss";
import l from "./list.module.scss";

// The Statements view (BACKLOG-0265 S5, Jony §1.7, §5.1, D-39): one row per closed month, the way
// a bank lists statements. A closed statement never changes, so this list only ever grows.
//
// LINKS FROM THE MONTH, NEVER FROM THE WIRE (Orly M-5). A row whose month isn't `yyyy-mm` is not
// shown, and both the CSV and the PDF links are built from the validated month (months.ts). The
// API's `csv_url` is the same address today; reading it would make a string from the wire an href.
//
// CSV is a plain `<a href download>`: the browser's own request carries the session cookie and the
// file is the stored bytes (contract §3, AC-3). PDF is the statement page with `?print=1`, which
// prints once after fonts are ready (§5.1) — the browser's print-to-PDF is the PDF.
//
// PHONE (§1.7) is its own composition, not the table squeezed: each month is one link to its
// statement, with the downloads on a line of their own (no link inside a link). The two layouts
// are swapped by CSS, so the hidden one is `display: none` and out of the accessibility tree.

const pdfLabel = (m: string) => `Open ${monthName(m)} statement and print or save as PDF`;
const csvLabel = (m: string) => `Download the ${monthName(m)} statement as CSV`;

function Downloads({ month }: { month: string }) {
  return (
    <span>
      <a href={csvHref(month)} download aria-label={csvLabel(month)} className={s.linkButton}>
        CSV
      </a>
      {" · "}
      <Link to={`${statementHref(month)}?print=1`} aria-label={pdfLabel(month)} className={s.linkButton}>
        PDF
      </Link>
    </span>
  );
}

const period = (r: StatementSummary) =>
  `${monthName(r.month)}${r.coverage_complete ? "" : " · partial month"}`;

const COLUMNS: TableColumn<StatementSummary>[] = [
  { key: "month", header: "Period", sortable: true, accessor: (r) => r.month, cell: period },
  {
    key: "closed",
    header: "Closed on",
    accessor: (r) => r.closed_at,
    cell: (r) => closedOnShort(r.closed_at),
  },
  { key: "people", header: "Pages people read", align: "end", cell: (r) => num(r.people_pages) },
  { key: "answer", header: "AI answer fetches", align: "end", cell: (r) => num(r.answer_fetches) },
  { key: "broken", header: "Broken links", align: "end", cell: (r) => num(r.broken_404s) },
  { key: "download", header: "Download", cell: (r) => <Downloads month={r.month} /> },
];

export function StatementsList({ data }: { data: StatementListResponse }) {
  const navigate = useNavigate();
  const rows = data.statements.filter((r) => isMonth(r.month));
  const open = isMonth(data.open_month) ? data.open_month : null;

  return (
    <section aria-labelledby="tlr-statements-eyebrow">
      <h2 id="tlr-statements-eyebrow" className={s.eyebrow}>
        Statements · Source: server log
      </h2>
      {rows.length === 0 ? (
        open ? (
          <p className={s.notice}>{noStatementsLine(open)}</p>
        ) : null
      ) : (
        <>
          <div className={l.wide}>
            <Table
              columns={COLUMNS}
              rows={rows}
              rowKey={(r) => r.month}
              caption="Closed monthly statements. Source: server log."
              initialState={{ sort: { key: "month", dir: "desc" } }}
              pageSize={24}
              onRowActivate={(r) => navigate(statementHref(r.month))}
            />
          </div>
          <ul className={`${s.rows} ${l.narrow}`}>
            {rows.map((r) => (
              <li key={r.month}>
                <Link to={statementHref(r.month)} className={l.rowLink}>
                  <span className={s.label}>{period(r)}</span> <span aria-hidden="true">▸</span>
                  <br />
                  <span className={s.peak}>
                    Closed {closedOnShort(r.closed_at).replace(/, \d{4}$/, "")} · {num(r.people_pages)} pages
                  </span>
                </Link>
                <Downloads month={r.month} />
              </li>
            ))}
          </ul>
          {open ? <p className={s.periodLine}>{nextStatementLine(open)}</p> : null}
        </>
      )}
    </section>
  );
}
