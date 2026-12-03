// The S4 views' typed fetch layer: crawl matrix, 404 ledger, request explorer, and the page list
// the matrix titles its rows with. Same rules as S3's `api.server.ts`, through its `call`: every
// fetch carries PAGE_FETCH_TIMEOUT_MS (BACKLOG-0257), and every failure comes back as a Result
// with words, never a throw that blanks the tab. A separate file so S5's additions to
// `api.server.ts` and these never touch the same lines.

import { backendHeaders } from "../api.server";
import { PAGE_FETCH_TIMEOUT_MS } from "../fetch-bounds";
import { call, type Result } from "./api.server";
import type { AiMode } from "./crawl";
import type { CrawlMatrixResponse, NotFoundResponse, PublishedPage, RequestsResponse } from "./ledger-types";
import { publishedPages } from "./redirect";
import type { Period } from "./types";

const obj = (b: unknown): b is Record<string, unknown> => typeof b === "object" && b !== null;
const isMatrix = (b: unknown): b is CrawlMatrixResponse => obj(b) && Array.isArray(b.rows) && obj(b.ingest);
const isNotFound = (b: unknown): b is NotFoundResponse =>
  obj(b) && Array.isArray(b.broken) && Array.isArray(b.scanner_top);
const isRequests = (b: unknown): b is RequestsResponse => obj(b) && Array.isArray(b.rows);
const isList = (b: unknown): b is unknown[] => Array.isArray(b);

/** The published pages a matrix can list (the sitemap's set, D-30). At most 500 rows: the
 *  contract's `limit` ceiling and the size Cesar's performance budget was set at. */
export const MATRIX_LIMIT = 500;

/**
 * D-24: ALWAYS the last 30 days, whatever the period switch says. A "Today" matrix would be
 * mostly blank cells, and here a blank cell is presented as a finding (§3.1, PQ-5).
 */
export function getCrawlMatrix(
  apiUrl: string,
  request: Request,
  view: AiMode,
  timeoutMs = PAGE_FETCH_TIMEOUT_MS,
) {
  return call(
    `${apiUrl}/api/analytics/crawl-matrix?period=30d&view=${view}&limit=${MATRIX_LIMIT}&offset=0`,
    { headers: backendHeaders(request) },
    isMatrix,
    timeoutMs,
  );
}

/** The 404 ledger follows the period switch (§4.2). */
export function getNotFound(
  apiUrl: string,
  request: Request,
  period: Period,
  timeoutMs = PAGE_FETCH_TIMEOUT_MS,
) {
  return call(
    `${apiUrl}/api/analytics/not-found?period=${period}`,
    { headers: backendHeaders(request) },
    isNotFound,
    timeoutMs,
  );
}

/** PROPOSED endpoint (see `RequestsResponse`); until S2 serves it, the explorer says it can't. */
export function getRequests(
  apiUrl: string,
  request: Request,
  period: Period,
  timeoutMs = PAGE_FETCH_TIMEOUT_MS,
) {
  return call(
    `${apiUrl}/api/analytics/requests?period=${period}`,
    { headers: backendHeaders(request) },
    isRequests,
    timeoutMs,
  );
}

/** Titles for the matrix rows and the redirect panel's page list: the public, published list. */
export async function getPublishedPages(
  apiUrl: string,
  request: Request,
  timeoutMs = PAGE_FETCH_TIMEOUT_MS,
): Promise<Result<PublishedPage[]>> {
  const res = await call(`${apiUrl}/api/pages`, { headers: backendHeaders(request) }, isList, timeoutMs);
  return res.ok ? { ok: true, data: publishedPages(res.data) } : res;
}
