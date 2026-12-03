// The crawlability matrix's view model (BACKLOG-0265 S4; Jony §3, Madi §4.3). Pure: every
// string a cell, a gap sentence or a note prints is derived here and pinned by a test.
//
// THE EMPTY CELL IS THE FINDING, so the three things that are NOT a finding are kept apart
// from it with care:
//   - "doesn't apply" (–): the column has no agent of the chosen kind. Which columns those are
//     comes from the API (`answer_columns` / `training_columns`), never from a list typed here:
//     Madi's review moved Amazon from "training only" to "has answer agents" the same day, and
//     a hard-coded list would have drawn Amazon's answer gaps as dashes.
//   - "the record is younger than 30 days": on day one every cell is blank because nothing
//     was recorded yet, not because nobody came. Sentences then say "since {first day}".
//   - "the API didn't say": if a response carries no column kinds, no cell is called n/a.

import type { CrawlCell, CrawlMatrixResponse, CrawlRow } from "./ledger-types";
import type { CrawlColumn, TrafficClass } from "./types";

const DAY_MS = 86_400_000;

export type AiMode = "answer" | "training";

export interface ColumnDef {
  key: CrawlColumn;
  /** Display name (Jony §3.5). */
  name: string;
  /** An AI column: the toggle applies to it. Google, Bing and Apple are search (D-27). */
  ai: boolean;
}

/** D-27: fixed order, search | AI, the seam between Apple and OpenAI. */
export const CRAWL_COLUMNS: readonly ColumnDef[] = [
  { key: "google", name: "Google", ai: false },
  { key: "bing", name: "Bing", ai: false },
  { key: "apple", name: "Apple", ai: false },
  { key: "openai", name: "OpenAI", ai: true },
  { key: "anthropic", name: "Anthropic", ai: true },
  { key: "perplexity", name: "Perplexity", ai: true },
  { key: "amazon", name: "Amazon", ai: true },
  { key: "other_ai", name: "Other AI", ai: true },
];

/** D-28 / D-3: `&ai=answer|training`, default answer; anything else is the default. */
export function parseAiMode(sp: URLSearchParams): AiMode {
  return sp.get("ai") === "training" ? "training" : "answer";
}

/** §2.8: the two AI classes force the toggle; every other class leaves the viewer's choice. */
export function effectiveMode(
  chosen: AiMode,
  selected: TrafficClass | null,
): { mode: AiMode; forced: boolean } {
  if (selected === "ai_answer") return { mode: "answer", forced: true };
  if (selected === "ai_training") return { mode: "training", forced: true };
  return { mode: chosen, forced: false };
}

/** Whole UTC days between the fetch's date and today's date (§3.2): 0 today, 1 yesterday. */
export function utcDaysAgo(iso: string, nowIso: string): number {
  const day = (ms: number) => Math.floor(ms / DAY_MS);
  return day(Date.parse(nowIso)) - day(Date.parse(iso));
}

/**
 * How many days the server record covers, when that is fewer than the matrix's 30. `null`
 * means the whole window is covered (or the API didn't say, and the contract's 30 stands).
 */
export function coverageDays(coverageStart: string | null | undefined, nowIso: string): number | null {
  if (!coverageStart) return null;
  const days = utcDaysAgo(coverageStart, nowIso) + 1;
  return days < 30 ? Math.max(days, 1) : null;
}

export function columnApplies(col: ColumnDef, mode: AiMode, resp: CrawlMatrixResponse): boolean {
  if (!col.ai) return true;
  const list = mode === "answer" ? resp.answer_columns : resp.training_columns;
  if (!list || list.length === 0) return true;
  return list.includes(col.key);
}

const PURPOSE_WORDS: Partial<Record<string, string>> = {
  on_request: "fetched for an answer",
  index: "indexed for answers",
  training: "read to learn from it",
};

export interface CellView {
  /** The visually-hidden text every cell carries (§3.6): "{who}, {when}, {answer}". */
  text: string;
  /** What the cell shows (§3.6; text only since 0363): today · 1d · 3d · 12d · – · blank, "!" for a non-OK answer. */
  short: string;
}

export function cellView(
  col: ColumnDef,
  cell: CrawlCell | undefined,
  applies: boolean,
  mode: AiMode,
  nowIso: string,
): CellView {
  if (!applies) {
    return {
      short: "–",
      text: `${col.name}, no ${mode === "answer" ? "answer agent" : "training crawler"}`,
    };
  }
  const days = cell?.last_fetch ? Math.max(0, utcDaysAgo(cell.last_fetch, nowIso)) : null;
  if (!cell || days === null || days > 30) {
    return { short: "", text: `${col.name}, not in 30 days` };
  }
  const when = days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  const purpose = cell.last_purpose ? PURPOSE_WORDS[cell.last_purpose] : undefined;
  // Who: the agent's own name (C-27, "Perplexity-User"), else the column's vendor.
  const parts = [
    cell.last_family_label ?? col.name,
    when,
    purpose,
    cell.last_status != null ? `answered ${cell.last_status}` : undefined,
  ];
  return {
    text: parts.filter(Boolean).join(", "),
    short: `${days === 0 ? "today" : `${days}d`}${cell.non_200 ? "!" : ""}`,
  };
}

export interface Gap {
  path: string;
  title: string;
  /** null = the whole-row summary (no applicable fetch at all). */
  column: CrawlColumn | null;
  lead: string;
  tail: string;
}

/**
 * §3.5: one sentence per blank, applicable cell, rows in the API's order (human views desc),
 * or one whole-row sentence when nothing applicable fetched the page at all.
 */
export function gapSentences(
  rows: readonly CrawlRow[],
  titles: ReadonlyMap<string, string>,
  resp: CrawlMatrixResponse,
  mode: AiMode,
  opts: { searchOnly?: boolean; since?: string },
): Gap[] {
  const window = opts.since ? `since ${opts.since}` : "in 30 days";
  const out: Gap[] = [];
  for (const r of rows) {
    const title = titles.get(r.path) ?? r.path;
    const cols = CRAWL_COLUMNS.filter((c) => (!opts.searchOnly || !c.ai) && columnApplies(c, mode, resp));
    const blank = cols.filter((c) => !r.cells.find((x) => x.column === c.key)?.last_fetch);
    if (blank.length === 0) continue;
    if (blank.length === cols.length) {
      const who = opts.searchOnly ? "No search engine" : "No search engine or AI";
      out.push({ path: r.path, title, column: null, lead: `${who} has fetched `, tail: ` ${window}.` });
      continue;
    }
    for (const c of blank) {
      // "Other AI" is a COLUMN — every AI agent without a column of its own — so its sentence names
      // the group, not "no other AI agent", which read as "no AI agent besides these" beside
      // filled OpenAI and Anthropic cells (Jony, 2026-09-30; 0265 integration pass). Verbs stay
      // "fetched" / "read": the log shows a visit, never a citation.
      const who = c.key === "other_ai" ? "None of the AI agents grouped under Other AI" : c.name;
      const training = c.ai && mode === "training";
      const has = c.key === "other_ai" ? "has" : "hasn't";
      const verb = training ? "read" : "fetched";
      const tail = !c.ai
        ? ` ${window}.`
        : training
          ? ` to learn from it ${window}.`
          : ` for an answer ${window}.`;
      out.push({ path: r.path, title, column: c.key, lead: `${who} ${has} ${verb} `, tail });
    }
  }
  return out;
}

/** "{title} ({path})", or just the path when the page has no title of its own. */
export function pageWords(g: Pick<Gap, "title" | "path">): string {
  return g.title === g.path ? g.path : `${g.title} (${g.path})`;
}

export function gapText(g: Gap): string {
  return `${g.lead}${pageWords(g)}${g.tail}`;
}

/** Keep the start and the slug end (§3.4): "/shop/rockstar-…-woman". */
export function truncateMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = Math.ceil((max - 1) / 2);
  return `${s.slice(0, head)}…${s.slice(s.length - (max - 1 - head))}`;
}
