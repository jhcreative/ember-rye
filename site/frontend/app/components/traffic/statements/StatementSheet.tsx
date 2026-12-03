import type { ReactNode } from "react";
import { Link } from "react-router";

import { TrendSvg as Trend } from "../../primitives/TrendSvg";
import type { StatementBody } from "../../../lib/traffic/statement-types";
import {
  buildStatement,
  closedLine,
  cssString,
  num,
  periodLine,
  printIdentifier,
  stampLines,
  type TotalRow,
} from "../../../lib/traffic/statement-view";
import st from "./statement.module.scss";

// One closed month, as a document (BACKLOG-0265 S5; Jony §1.8, §5.2–5.5, D-40…D-44). It is read on
// screen and printed to PDF from the same markup: the print stylesheet (statement.module.scss)
// removes the Workbench chrome and this page's two controls, and nothing is scaled to fit.
//
// A DOCUMENT, NOT A DASHBOARD. One column capped at 760px, numbered sections, each an <h2> under
// the one <h1> title block, so a printed or read-aloud statement has a correct outline. The totals
// are a semantic <table>, not the Table primitive: a statement doesn't sort or filter.
//
// HOSTILE STRINGS (Orly M-5). Paths and referrers are attacker-written (a scanner chooses the path
// it asks for). Every one is React text; none becomes an href — on a statement the path already IS
// the address, and it prints as text. The only links are the note markers, their way back, and the
// list. SVG is JSX only. The one <style> this renders carries a CSS string built by `cssString`,
// whose output alphabet cannot close a string, a rule or an element.

const Speech = ({ text, speech }: { text: string; speech: string }) => (
  <>
    <span aria-hidden="true">{text}</span>
    <span className={st.vh}>{speech}</span>
  </>
);

const NoteRef = ({ n }: { n: number }) => (
  <sup>
    <a href={`#note-${n}`} id={`ref-${n}`} aria-label={`Note ${n}`}>
      {n}
    </a>
  </sup>
);

/** D-41: a static line per class, now the house Trend's `mini` (BACKLOG-0284): a fixed shape,
 *  zero-based, gaps kept as breaks, the same geometry on screen and on paper. Each class keeps
 *  its own scale (D-8); the row's figures beside it state the numbers. No motion: a statement is
 *  read, and printed. */
function Daily({ counts }: { counts: ReadonlyArray<number | null> }) {
  return <Trend values={counts} n={counts.length} size="mini" />;
}

function Section({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className={st.section} aria-labelledby={`st-${n}`}>
      <h2 id={`st-${n}`}>
        <span className={st.n}>{n}</span> {title}
      </h2>
      {children}
    </section>
  );
}

const Empty = ({ children }: { children: string }) => <p className={st.empty}>{children}</p>;

export function StatementSheet({
  body,
  siteName,
  animateStamp,
}: {
  body: StatementBody;
  siteName: string;
  animateStamp: boolean;
}) {
  const v = buildStatement(body);
  const [closed, closedDate] = stampLines(body.closed_at);
  const cols = v.hasDaily ? 5 : 4;
  const row = (r: TotalRow) => (
    <tr key={r.key} className={r.ink === "subtle" ? st.subtle : undefined}>
      <th scope="row">{r.label}</th>
      <td>{num(r.thisMonth)}</td>
      <td>
        {r.lastMonth === null ? "—" : num(r.lastMonth)}
        {r.note ? <NoteRef n={r.note} /> : null}
      </td>
      <td>
        <Speech {...r.change} />
      </td>
      {v.hasDaily ? <td className={st.daily}>{r.daily ? <Daily counts={r.daily} /> : null}</td> : null}
    </tr>
  );

  return (
    <article className={st.sheet} aria-labelledby="statement-title">
      {/* The printed footer's identifier (§5.4). Chromium prints margin boxes; a browser that doesn't
          simply prints without it — an acceptable degrade. */}
      <style>{`@page{@bottom-left{content:${cssString(printIdentifier(siteName, body.month))}}}`}</style>
      <div className={st.toolbar}>
        <Link to="/workbench/audience/statements" className={st.back}>
          ← All statements
        </Link>
        <button type="button" className={st.print} onClick={() => window.print()}>
          Print or save PDF
        </button>
      </div>

      <header className={st.titleBlock}>
        <h1 id="statement-title" tabIndex={-1}>
          <span className={st.site}>{siteName}</span> <span>Traffic statement</span>
        </h1>
        <p className={st.period}>{periodLine(body)}</p>
        <p className={st.closed}>{closedLine(body)}</p>
        <div className={animateStamp ? `${st.stamp} ${st.stampIn}` : st.stamp} aria-hidden="true">
          <span>{closed}</span>
          <span>{closedDate}</span>
        </div>
      </header>

      <p className={st.opening}>{v.opening}</p>

      <Section n={1} title="Totals by kind · Source: server log">
        <table className={st.table}>
          <caption className={st.vh}>
            Requests by kind in {v.thisWord}, against {v.lastWord}. Source: server log.
          </caption>
          <thead>
            <tr>
              <th scope="col">Kind</th>
              <th scope="col">{v.thisWord}</th>
              <th scope="col">{v.lastWord}</th>
              <th scope="col">
                Change
                {v.partialNote ? <NoteRef n={v.partialNote} /> : null}
              </th>
              {v.hasDaily ? (
                <th scope="col" className={st.daily}>
                  Daily
                </th>
              ) : null}
            </tr>
          </thead>
          {v.groups.map((g) => (
            <tbody key={g.key}>
              <tr>
                <th scope="rowgroup" colSpan={cols}>
                  {g.label}
                </th>
              </tr>
              {g.rows.map(row)}
            </tbody>
          ))}
          <tfoot>
            <tr>
              <th scope="row">
                All requests{" "}
                <span className={st.caption}>
                  {v.all.unaccounted === 0
                    ? "(adds up to every line in the server log)"
                    : `(${num(Math.abs(v.all.unaccounted))} ${v.all.unaccounted > 0 ? "more than" : "fewer than"} the lines above)`}
                </span>
              </th>
              <td>{num(v.all.thisMonth)}</td>
              <td>{v.all.lastMonth === null ? "—" : num(v.all.lastMonth)}</td>
              <td>
                <Speech {...v.all.change} />
              </td>
              {v.hasDaily ? <td className={st.daily} /> : null}
            </tr>
          </tfoot>
        </table>
      </Section>

      <Section n={2} title="Top pages · Source: server log">
        {v.topPages.length ? (
          <table className={st.table}>
            <thead>
              <tr>
                <th scope="col">Page</th>
                <th scope="col">Views by people</th>
                {v.hasPageChange ? <th scope="col">Change</th> : null}
              </tr>
            </thead>
            <tbody>
              {v.topPages.map((p) => (
                <tr key={p.path}>
                  <th scope="row">{p.path}</th>
                  <td>{num(p.count)}</td>
                  {v.hasPageChange ? (
                    <td>
                      <Speech {...p.change} />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty>{`No page views by people in ${v.thisWord}.`}</Empty>
        )}
      </Section>

      <Section n={3} title="Top pages fetched for an answer · Source: server log">
        {v.answerFetched.length ? (
          <table className={st.table}>
            <thead>
              <tr>
                <th scope="col">Page</th>
                <th scope="col">Fetches</th>
                <th scope="col" className={st.text}>
                  Which AI
                </th>
              </tr>
            </thead>
            <tbody>
              {v.answerFetched.map((p) => (
                <tr key={p.path}>
                  <th scope="row">{p.path}</th>
                  <td>{num(p.count)}</td>
                  <td className={st.text}>{p.agents}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty>{`No AI fetched a page for an answer in ${v.thisWord}.`}</Empty>
        )}
      </Section>

      <Section n={4} title="Who couldn't find what · Source: server log">
        {v.gaps.length ? (
          <ul className={st.list}>
            {v.gaps.map((g) => (
              <li key={g.path}>
                {g.lead} {g.path}
                {g.tail}
              </li>
            ))}
          </ul>
        ) : (
          <Empty>{`Every page was fetched by every search engine and AI agent listed here in ${v.thisWord}.`}</Empty>
        )}
      </Section>

      <Section n={5} title="Broken links people hit · Source: server log">
        {v.broken.length ? (
          <table className={st.table}>
            <thead>
              <tr>
                <th scope="col">Page</th>
                <th scope="col">Hits</th>
                <th scope="col" className={st.text}>
                  Came from
                </th>
              </tr>
            </thead>
            <tbody>
              {v.broken.map((b) => (
                <tr key={b.path}>
                  <th scope="row">{b.path}</th>
                  <td>{num(b.count)}</td>
                  <td className={st.text}>{b.top_referrer ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty>{`No one hit a broken link in ${v.thisWord}.`}</Empty>
        )}
      </Section>

      <Section n={6} title="Page views, two ways">
        <p className={st.prose}>{v.beacon}</p>
        <p className={st.prose}>{v.visitors}</p>
      </Section>

      <section className={st.section} aria-labelledby="st-notes">
        <h2 id="st-notes">Notes</h2>
        {v.notes.length ? (
          <ol className={`${st.list} ${st.notes}`}>
            {v.notes.map((n) => (
              <li key={n.n} id={`note-${n.n}`}>
                {n.text}{" "}
                <a href={`#ref-${n.n}`} aria-label={`Back to note ${n.n}'s mark`}>
                  ↩
                </a>
              </li>
            ))}
          </ol>
        ) : null}
        <h3>How this is counted</h3>
        <ul className={st.list}>
          {body.methodology.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      </section>
    </article>
  );
}
