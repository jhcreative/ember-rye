// The Traffic tab's typed fetch layer (BACKLOG-0265 S3). Server-side only: the route's loader
// calls it with the viewer's cookie, the browser never talks to these endpoints directly.
//
// EVERY FETCH HAS A TIMEOUT (BACKLOG-0257, the contract's "every fetch carries a timeout").
// PAGE_FETCH_TIMEOUT_MS, not a new constant: the ingest POST may parse up to 64 MiB of log in
// one call, and the contract sizes that pass inside the 10s bound. A backend that accepts the
// connection and never answers would otherwise hold the Workbench render for minutes.
//
// A RESULT, NOT A THROW. The caller gets `ok: true` with typed data or `ok: false` with a
// failure it can put into words (DOD-5). The one failure that must never be drawn as "zero
// traffic" is the 503 TRAFFIC_LOG_UNAVAILABLE (no log AND nothing ever ingested), so it gets
// its own kind rather than hiding inside a generic HTTP error.

import { backendHeaders } from "../api.server";
import { PAGE_FETCH_TIMEOUT_MS } from "../fetch-bounds";
import type { AnalyticsError, IngestStatus, Period, TrafficResponse } from "./types";

export type TrafficFailureKind = "log_unavailable" | "unauthenticated" | "timeout" | "network" | "http";

export interface TrafficFailure {
  kind: TrafficFailureKind;
  status: number | null;
  /** Human words for the section's error line (§9.5 `{reason}`); never a stack or a path. */
  message: string;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: TrafficFailure };

const TIMEOUT_WORDS = "The server didn't answer in time.";

export async function call<T>(
  url: string,
  init: RequestInit,
  valid: (body: unknown) => body is T,
  timeoutMs: number,
): Promise<Result<T>> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return {
      ok: false,
      error: timedOut
        ? { kind: "timeout", status: null, message: TIMEOUT_WORDS }
        : { kind: "network", status: null, message: "The server couldn't be reached." },
    };
  }
  if (res.status === 401) {
    return { ok: false, error: { kind: "unauthenticated", status: 401, message: "Your session has ended." } };
  }
  if (!res.ok) {
    let code = "";
    let message = `The server answered with an error (${res.status}).`;
    try {
      const body = (await res.json()) as Partial<AnalyticsError>;
      code = body.error?.code ?? "";
      if (body.error?.message) message = body.error.message;
    } catch {
      // Not the JSON envelope (a proxy's HTML error page): keep the status-only words.
    }
    const kind = res.status === 503 && code === "TRAFFIC_LOG_UNAVAILABLE" ? "log_unavailable" : "http";
    return { ok: false, error: { kind, status: res.status, message } };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch (err) {
    // The body can time out too: the signal covers the whole exchange, not just the headers.
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return {
      ok: false,
      error: {
        kind: timedOut ? "timeout" : "http",
        status: res.status,
        message: timedOut ? TIMEOUT_WORDS : "The server's answer couldn't be read.",
      },
    };
  }
  if (!valid(body)) {
    return {
      ok: false,
      error: {
        kind: "http",
        status: res.status,
        message: "The server's answer wasn't in the expected shape.",
      },
    };
  }
  return { ok: true, data: body };
}

// Shape checks are deliberately shallow: `types.gen.ts` + `api-drift` own the contract. These
// only stop a wrong-shaped body (an old backend, a proxy page served as 200) from reaching a
// component as `undefined.map`, which would blank the whole tab instead of one section.
const isIngest = (b: unknown): b is IngestStatus =>
  typeof b === "object" && b !== null && typeof (b as IngestStatus).state === "string";
const isTraffic = (b: unknown): b is TrafficResponse =>
  typeof b === "object" &&
  b !== null &&
  Array.isArray((b as TrafficResponse).classes) &&
  isIngest((b as TrafficResponse).ingest);

/** POST /api/analytics/traffic/ingest — bounded, idempotent, single-flight on the server (C-7). */
export function postIngest(apiUrl: string, request: Request, timeoutMs = PAGE_FETCH_TIMEOUT_MS) {
  return call(
    `${apiUrl}/api/analytics/traffic/ingest`,
    { method: "POST", headers: backendHeaders(request) },
    isIngest,
    timeoutMs,
  );
}

/** GET /api/analytics/traffic?period= — all classes, fixed order, no ?class (the hero needs all). */
export function getTraffic(
  apiUrl: string,
  request: Request,
  period: Period,
  timeoutMs = PAGE_FETCH_TIMEOUT_MS,
) {
  return call(
    `${apiUrl}/api/analytics/traffic?period=${period}`,
    { headers: backendHeaders(request) },
    isTraffic,
    timeoutMs,
  );
}
