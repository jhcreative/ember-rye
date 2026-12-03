// The Audience tabs' loaders share one opening move (ADR-0105): ingest, then read. Opening a
// ledger tab IS the event that brings the record up to date — there is no schedule (compute
// restraint, ADR-0104 §6) — so every tab that reads the record POSTs ingest first, on its own,
// bounded and single-flight on the server (C-7). A failed ingest never fails the tab: the reads
// carry the ingest state and say it plainly. A lapsed session anywhere sends the editor to sign
// in and back to the very tab and window they asked for.

import { redirect } from "react-router";

import type { Result } from "./api.server";
import { postIngest } from "./api.server";

/** /login, returning to this exact address (tab + ?period/?class/?ai). */
export function loginFor(request: Request): string {
  const url = new URL(request.url);
  return `/login?next=${encodeURIComponent(url.pathname + url.search)}`;
}

/** Throws the sign-in redirect when any read came back unauthenticated. */
export function signInIfLapsed(request: Request, results: ReadonlyArray<Result<unknown>>): void {
  for (const r of results) {
    if (!r.ok && r.error.kind === "unauthenticated") throw redirect(loginFor(request));
  }
}

/** POST ingest (C-7); only a lapsed session stops the tab. */
export async function ingestOnOpen(apiUrl: string, request: Request): Promise<void> {
  signInIfLapsed(request, [await postIngest(apiUrl, request)]);
}
