// BACKLOG-0265 S4 — wire types for the crawlability matrix, the 404 ledger, the request explorer
// and the redirect write. Aliases of `app/lib/api/types.gen.ts` since the integration pass (DOD-2),
// for the reason `types.ts` gives. `PublishedPage` alone is ours: the two fields of the public page
// list the ledger reads.
//
// Nothing here is a runtime value: this file compiles to zero bytes.

import type { components } from "../api/types.gen";

type S = components["schemas"];

/**
 * `last_family` is a taxonomy id ("perplexity.user"); `last_family_label` (C-27) is its display
 * name ("Perplexity-User"), which is what a cell's text says.
 */
export type CrawlCell = S["CrawlCell"];
export type CrawlRow = S["CrawlRow"];
/** `training_columns` / `answer_columns` (C-21): which columns have an agent of each kind (D-29). */
export type CrawlMatrixResponse = S["CrawlMatrixResponse"];
/** `top_referrer` is a same-origin path or a cross-origin ORIGIN (O-5). Attacker-written either way. */
export type BrokenRow = S["BrokenRow"];
export type ScannerPattern = S["ScannerPattern"];
export type NotFoundResponse = S["NotFoundResponse"];
/** `GET /api/analytics/requests` (C-27): aggregates only, never a line, an address or a UA (O-4). */
export type RequestRow = S["RequestRow"];
export type RequestsResponse = S["RequestsResponse"];
/** `PUT /api/redirects` — schemas/redirects.py (REDIRECTS-01), the honest manifest. */
export type RedirectBulkResult = S["RedirectBulkResult"];

/** The public page list's fields the ledger reads (`GET /api/pages`, published only). */
export interface PublishedPage {
  path: string;
  title: string;
}
