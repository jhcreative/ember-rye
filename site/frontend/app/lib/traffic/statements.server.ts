// The statements' typed fetch layer (BACKLOG-0265 S5). Server-side only: the loaders call it with
// the viewer's cookie. Same `call` as the Traffic tab (api.server.ts): PAGE_FETCH_TIMEOUT_MS on
// every request (BACKLOG-0257; the backend's budget for these stored rows is 50 ms p95, so the
// bound only ever bites on a hung backend), and a Result the caller puts into words — never a throw.
//
// The CSV is NOT fetched here: it is a plain `<a href download>` on the list (contract §3), so the
// session cookie rides the browser's own request and the bytes are the stored file, untouched.

import { backendHeaders } from "../api.server";
import { PAGE_FETCH_TIMEOUT_MS } from "../fetch-bounds";
import { call } from "./api.server";
import type { StatementBody, StatementListResponse } from "./statement-types";

// Shallow shape checks, as api.server.ts: `types.gen.ts` + `api-drift` own the contract; these stop
// a proxy page served as 200 from reaching a component as `undefined.map`.
const isList = (b: unknown): b is StatementListResponse =>
  typeof b === "object" &&
  b !== null &&
  Array.isArray((b as StatementListResponse).statements) &&
  typeof (b as StatementListResponse).open_month === "string";
const isBody = (b: unknown): b is StatementBody =>
  typeof b === "object" &&
  b !== null &&
  typeof (b as StatementBody).month === "string" &&
  Array.isArray((b as StatementBody).totals) &&
  typeof (b as StatementBody).coverage === "object";

/** GET /api/analytics/statements — every closed month, newest first, and the open month. */
export function getStatements(apiUrl: string, request: Request, timeoutMs = PAGE_FETCH_TIMEOUT_MS) {
  return call(`${apiUrl}/api/analytics/statements`, { headers: backendHeaders(request) }, isList, timeoutMs);
}

/** GET /api/analytics/statements/{month} — `month` MUST already be validated (months.isMonth). */
export function getStatement(
  apiUrl: string,
  request: Request,
  month: string,
  timeoutMs = PAGE_FETCH_TIMEOUT_MS,
) {
  return call(
    `${apiUrl}/api/analytics/statements/${month}`,
    { headers: backendHeaders(request) },
    isBody,
    timeoutMs,
  );
}
