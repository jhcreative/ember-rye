import { useEffect, useId, useRef, useState } from "react";

import { Segmented } from "../../primitives/Segmented";
import { SidePanel } from "../../primitives/SidePanel";
import { SectionError } from "../TrafficParts";
import { useFocusLanding } from "../focus";
import l from "../ledger.module.scss";
import s from "../traffic.module.scss";
import type { Result } from "../../../lib/traffic/api.server";
import {
  CRAWL_COLUMNS,
  cellView,
  columnApplies,
  coverageDays,
  effectiveMode,
  gapSentences,
  pageWords,
  truncateMiddle,
  type AiMode,
} from "../../../lib/traffic/crawl";
import { num } from "../../../lib/traffic/format";
import type { CrawlMatrixResponse } from "../../../lib/traffic/ledger-types";
import type { TrafficClass } from "../../../lib/traffic/types";
import { MQ_MOBILE } from "../../../lib/breakpoints";

// "Who can find each page" (BACKLOG-0265 S4; Jony §3, Madi §4.3, D-24–D-32, D-54).
//
// A REAL <table>, NOT role="grid" (§8.3): the cells aren't interactive, and a grid would promise
// arrow-key navigation that means nothing. TEXT ONLY (BACKLOG-0363, John 2026-10-05: "make 'text'
// the only view and get rid of 'marks' option altogether"): a sighted reader sees each cell's
// short words (today · 3d · – · blank), a screen reader hears its full ones (§3.6), and the key
// in Gap analysis says what the short forms mean.
//
// BOTH AI VIEWS ARRIVE WITH THE PAGE. The loader asks for `view=answer` and `view=training` side
// by side, so the AI activity toggle — and the class filter that forces it (§2.8) — is a URL
// replace with no loader run: no ingest re-POST for flipping a switch (compute restraint).

const HEAD_WORDS: Record<AiMode, string> = { answer: "no answer agent", training: "no training crawler" };
const NARROW = MQ_MOBILE;

export function CrawlMatrix({
  answer,
  training,
  titles,
  chosen,
  onChoose,
  selected,
  now,
  coverageStart,
  onRetry,
  busy,
}: {
  answer: Result<CrawlMatrixResponse>;
  training: Result<CrawlMatrixResponse>;
  titles: ReadonlyMap<string, string>;
  chosen: AiMode;
  onChoose: (mode: AiMode) => void;
  selected: TrafficClass | null;
  now: string;
  coverageStart: string | null;
  onRetry: () => void;
  busy: boolean;
}) {
  const headId = useId();
  const [narrow, setNarrow] = useState(false);
  const [shown, setShown] = useState(25);
  const [gapsOpen, setGapsOpen] = useState(false);
  // A "Try again" that succeeds removes itself (S6): the section's heading takes the landing.
  const headRef = useRef<HTMLHeadingElement>(null);
  // 0364: the matrix header pins under the bar, so it must know the bar's height as it is now
  // (it wraps on a phone, and grows by a line when the map is narrowed). Measured, like the tabs
  // row's own --tlr-site-tabs-bar-h (SectionTabs).
  const sectionRef = useRef<HTMLElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const section = sectionRef.current;
    const bar = barRef.current;
    if (!section || !bar || typeof ResizeObserver !== "function") return;
    const apply = () =>
      section.style.setProperty(
        "--tlr-crawl-head-top",
        `calc(var(--tlr-site-tabs-bar-h, 44px) + ${bar.getBoundingClientRect().height}px)`,
      );
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);

  // D-30: 25 rows on desktop, 10 on a phone. The server renders the desktop count; a phone
  // narrows after hydration (the rows are real either way, only how many show first differs).
  useEffect(() => {
    if (typeof window.matchMedia !== "function" || !window.matchMedia(NARROW).matches) return;
    setNarrow(true);
    setShown(10);
  }, []);

  const { mode, forced } = effectiveMode(chosen, selected);
  const result = mode === "answer" ? answer : training;
  useFocusLanding(headRef, result.ok);
  const searchOnly = selected === "search";
  const covered = coverageDays(coverageStart, now);
  const since = covered
    ? new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(
        Date.parse(coverageStart ?? now),
      )
    : undefined;

  const note = !selected
    ? null
    : searchOnly
      ? "Showing search engines only."
      : selected === "ai_answer" || selected === "ai_training"
        ? null
        : "This map only covers search engines and AI.";

  // John, 2026-10-02: the same treatment as Traffic. One pinned, padded bar — the AI activity
  // toggle and the Gap analysis link — then the matrix. No eyebrow, no prose on the
  // page: the gap sentences, the key and the notes that explain the map open in a side panel.
  return (
    <section ref={sectionRef} className={l.section} aria-labelledby={headId}>
      <h2 id={headId} ref={headRef} tabIndex={-1} className={s.vh}>
        Who can find each page · Source: server log · Last 30 days
      </h2>
      <div ref={barRef} className={s.pinned}>
        <Segmented
          label="AI activity"
          hideLabel
          options={[
            { value: "answer", label: "Answer fetches" },
            { value: "training", label: "Training crawls" },
          ]}
          value={mode}
          onChange={onChoose}
          disabled={forced}
        />
        {result.ok ? (
          <button type="button" className={s.barLink} onClick={() => setGapsOpen(true)}>
            Gap analysis
          </button>
        ) : null}
        {/* What the map is narrowed to is STATE, not explanation: it stays in the bar, in sight
            (§2.8 — the hero's filter reaches the matrix, visibly). */}
        {note ? <p className={s.barState}>{note}</p> : null}
      </div>
      {!result.ok ? (
        result.error.kind === "log_unavailable" ? (
          <p className={s.notice}>Nothing to map until the server keeps a record of its visits.</p>
        ) : (
          <SectionError reason={result.error.message} onRetry={onRetry} busy={busy} />
        )
      ) : (
        <>
          <Matrix
            data={result.data}
            titles={titles}
            mode={mode}
            now={now}
            searchOnly={searchOnly}
            shown={shown}
            onMore={() => setShown(narrow ? shown + 10 : Infinity)}
            narrow={narrow}
          />
          <SidePanel open={gapsOpen} onClose={() => setGapsOpen(false)} title="Gap analysis" wide>
            <GapAnalysis
              data={result.data}
              titles={titles}
              mode={mode}
              searchOnly={searchOnly}
              since={since}
              covered={covered}
            />
          </SidePanel>
        </>
      )}
    </section>
  );
}

/** The side panel: every gap, then what the map can't say on its face — the notes and the key. */
function GapAnalysis({
  data,
  titles,
  mode,
  searchOnly,
  since,
  covered,
}: {
  data: CrawlMatrixResponse;
  titles: ReadonlyMap<string, string>;
  mode: AiMode;
  searchOnly: boolean;
  since: string | undefined;
  covered: number | null;
}) {
  const gaps = gapSentences(data.rows, titles, data, mode, { searchOnly, since });
  return (
    <div className={l.gaps}>
      {data.rows.length === 0 ? (
        <p className={s.notice}>No published pages to map yet.</p>
      ) : gaps.length === 0 ? (
        <p className={l.gap}>
          Every page has been fetched by every search engine and AI agent listed here in the last 30 days.
        </p>
      ) : (
        gaps.map((g) => (
          <p key={`${g.path} ${g.column ?? "row"}`} className={l.gap}>
            {g.lead}
            {g.title === g.path ? (
              g.path
            ) : (
              <>
                <strong>{g.title}</strong> ({g.path})
              </>
            )}
            {g.tail}
          </p>
        ))
      )}
      {covered ? (
        <p className={l.note}>
          The server record starts on {since}, so this map covers {covered} {covered === 1 ? "day" : "days"}{" "}
          so far, not 30.
        </p>
      ) : null}
      {mode === "training" && !searchOnly ? (
        <p className={l.note}>
          Google doesn&apos;t say which of its fetches are for training, so its column shows search only.
        </p>
      ) : null}
      {data.total_rows > data.rows.length ? (
        <p className={l.note}>
          The map shows the {num(data.rows.length)} pages people read most, of {num(data.total_rows)}.
        </p>
      ) : null}
      <p className={l.note}>
        Search engines and AI agents are named by how they identify themselves.
        {data.unlisted_fetched_paths > 0
          ? ` They also fetched ${num(data.unlisted_fetched_paths)} addresses that aren't published pages; the request explorer lists them.`
          : ""}
      </p>
      <Legend />
    </div>
  );
}

function Matrix({
  data,
  titles,
  mode,
  now,
  searchOnly,
  shown,
  onMore,
  narrow,
}: {
  data: CrawlMatrixResponse;
  titles: ReadonlyMap<string, string>;
  mode: AiMode;
  now: string;
  searchOnly: boolean;
  shown: number;
  onMore: () => void;
  narrow: boolean;
}) {
  // "Show all" / "Show 10 more" (S6): focus lands on the first row it revealed.
  const rowRef = useRef<HTMLTableCellElement>(null);
  const [landRow, setLandRow] = useState<number | null>(null);
  useEffect(() => {
    if (landRow !== null) rowRef.current?.focus();
  }, [landRow, shown]);
  const applies = CRAWL_COLUMNS.map((c) => columnApplies(c, mode, data));
  const rows = data.rows.slice(0, shown);
  const more = data.rows.length - rows.length;
  const kind = mode === "answer" ? "AI answer fetches" : "AI training crawls";
  const hide = (ai: boolean) => (searchOnly && ai ? { "aria-hidden": true as const, className: l.dim } : {});

  return (
    <>
      {data.rows.length === 0 ? <p className={s.notice}>No published pages to map yet.</p> : null}
      {/* The declared exception to BACKLOG-0268's no-sideways-scroll rule: a matrix whose
          columns ARE the comparison (who fetched which page). Stacking it would destroy the
          reading it exists for; its first column pins while the rest scroll. Styled as the
          Table primitive is (John, 2026-10-02): caption-label headers, 57px rows, hairlines. */}
      <table className={l.matrix} data-tlr-table-exception="matrix">
        <caption>
          Who fetched each page in the last 30 days: search engines and {kind}. Source: server log.
        </caption>
        <thead>
          <tr>
            <th scope="col">Page</th>
            {CRAWL_COLUMNS.map((c, i) => (
              <th key={c.key} scope="col" data-seam={c.key === "openai" ? "" : undefined} {...hide(c.ai)}>
                {c.name}
                {applies[i] ? null : <span className={l.kind}>{HEAD_WORDS[mode]}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const title = titles.get(r.path) ?? r.path;
            return (
              <tr key={r.path}>
                <th
                  scope="row"
                  ref={i === landRow ? rowRef : undefined}
                  tabIndex={i === landRow ? -1 : undefined}
                >
                  <span className={`${l.page} tlr-page-title`}>{title}</span>
                  <code className={l.path} title={r.path} aria-hidden="true">
                    {truncateMiddle(r.path, 34)}
                  </code>
                  <span className={s.vh}>{r.path}</span>
                </th>
                {CRAWL_COLUMNS.map((c, i) => {
                  const v = cellView(
                    c,
                    r.cells.find((x) => x.column === c.key),
                    applies[i],
                    mode,
                    now,
                  );
                  const h = hide(c.ai);
                  return (
                    <td
                      key={c.key}
                      data-seam={c.key === "openai" ? "" : undefined}
                      {...h}
                      className={[h.className, applies[i] ? "" : l.na].filter(Boolean).join(" ") || undefined}
                    >
                      {v.short ? <span aria-hidden="true">{v.short}</span> : null}
                      <span className={s.vh}>{v.text}</span>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {more > 0 ? (
        <button
          type="button"
          className={s.linkButton}
          onClick={() => {
            setLandRow(rows.length);
            onMore();
          }}
        >
          {narrow ? `Show ${Math.min(10, more)} more` : `Show all ${num(data.rows.length)} pages`}
        </button>
      ) : null}
    </>
  );
}

/** §3.7, as words (0363; Madi): every short form a cell can show, beside what it means. */
function Legend() {
  return (
    <ul className={l.legend} aria-label="Key">
      <li>
        <span className={l.short}>today</span> Fetched today
      </li>
      <li>
        <span className={l.short}>3d</span> Fetched 3 days ago
      </li>
      <li>
        <span className={l.short}>!</span> After the day: the last answer wasn&apos;t a working page
      </li>
      <li>(blank) Not in the last 30 days</li>
      <li>
        <span className={`${l.short} ${l.na}`}>–</span> This company has no agent for this
      </li>
    </ul>
  );
}
