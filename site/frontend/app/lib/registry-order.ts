// The Feeds and Galleries registries read newest first (ADR-0105 canon rule 5, BACKLOG-0301).
//
// Each registry row carries a server-stamped `created_at` (backend `core/registry_dates.py`).
// The stored ARRAY keeps its order, because the public render and feed resolution read it, so
// the Workbench orders its own copy here, the same way `newest-first.ts` does for Tags.
//
// Two rules on top of `newestFirst`:
// - Rows from before 0301 have no date. They read after every dated row, in REVERSE array order,
//   which is the order they were added (the array only ever appended). `newestFirst` keeps
//   ties and undated rows in input order, so reversing the input first gives exactly that, and
//   rows stamped by one save (one shared instant) keep the same reverse-array order.
// - A row added in this view isn't saved yet, so it has no server date. `stampNew` gives it a
//   local one so it reads on top, where the newest belongs. It is never sent: the row → binding
//   mappers (`feedRowToBinding`, `galleryRowsToBindings`) name every field they send, and the
//   server ignores a client `created_at` anyway.

import { newestFirst } from "./newest-first";

/** A copy of `rows`, newest first by `at(row)`; undated rows last, in reverse input order. */
export function registryNewestFirst<T>(
  rows: readonly T[],
  at: (row: T) => string | null | undefined,
): T[] {
  return newestFirst([...rows].reverse(), at);
}

/** `row` with a local `created_at`, for a row the author just added (see above). */
export function stampNew<T extends object>(
  row: T,
  now: Date = new Date(),
): T & { created_at: string } {
  return { ...row, created_at: now.toISOString() };
}
