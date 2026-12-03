// BACKLOG-0265 S5 — the statements' wire types. Aliases of `app/lib/api/types.gen.ts` since the
// integration pass (DOD-2), for the reason `types.ts` gives.
//
// A stored statement is never rewritten, so every StatementBody field added after the first close
// is optional in the schema (C-28): `daily` (D-41) and `PathCount.previous_count` may be absent on
// an old statement, and the page renders without them.
//
// Nothing here is a runtime value: this file compiles to zero bytes.

import type { components } from "../api/types.gen";

type S = components["schemas"];

export type StatementSummary = S["StatementSummary"];
/** `statements` newest first; `open_month` is the month still being recorded. */
export type StatementListResponse = S["StatementListResponse"];
export type Coverage = S["Coverage"];
/** `last_month` is the previous month AS ITS STATEMENT CLOSED it (C-28); the page applies adjustments. */
export type StatementClassLine = S["StatementClassLine"];
/** `previous_count` (C-28): null when the record did not cover the previous month. */
export type PathCount = S["PathCount"];
export type AnswerFetch = S["AnswerFetch"];
export type CrawlGap = S["CrawlGap"];
export type BrokenRow = S["BrokenRow"];
/** A reclassification of the PREVIOUS month (C-12): restated − as closed, with its `reason` (C-28). */
export type Adjustment = S["Adjustment"];
export type ClassDaily = S["ClassDaily"];
export type StatementBody = S["StatementBody"];
