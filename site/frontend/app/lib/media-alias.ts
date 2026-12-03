// BACKLOG-0511 — a library image's stable name: the alias `/api/media/named/{alias}?w=` resolves,
// so a site layer (an Alteration, which can point at media only by URL) survives a rebuild that
// changes every uuid. The pure rules the field applies before its one write live here so vitest
// can reach them, as media-credit.ts does.
//
// Naming an image PUBLISHES it (Orly, 2026-11-24): media has no draft state, and a name can be
// guessed where a uuid cannot. The field says so, and the name is never filled in for the editor.

import { workbenchFetch } from "./session-expired";

/** The server's bounds (core/media_meta.py MEDIA_TEXT_MAX, ALIAS_RE; migration 0070's CHECK). */
export const MEDIA_ALIAS_MAX = 60;
export const MEDIA_ALIAS_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The URL a site layer writes for this name: the largest uncropped rendition. */
export function namedMediaUrl(alias: string): string {
  return `/api/media/named/${alias}?w=1600`;
}

/**
 * What the field would send for this draft, or why it can't: blank clears (null, never ""), and
 * a name the server would refuse is said here rather than by a 422 after Save. Never lowercased
 * or slugged on the editor's behalf: the name they see is the name the URL carries.
 */
export function aliasDraft(
  draft: string,
  saved: string | null,
):
  | { send: false; reason: "unchanged" }
  | { send: false; reason: "too-long" | "not-a-slug"; message: string }
  | { send: true; alias: string | null } {
  const next = draft.trim() || null;
  if (next === (saved || null)) return { send: false, reason: "unchanged" };
  if (next !== null && next.length > MEDIA_ALIAS_MAX) {
    return {
      send: false,
      reason: "too-long",
      message: `At most ${MEDIA_ALIAS_MAX} characters.`,
    };
  }
  if (next !== null && !MEDIA_ALIAS_RE.test(next)) {
    return {
      send: false,
      reason: "not-a-slug",
      message: "Lowercase letters and digits, joined by single hyphens.",
    };
  }
  return { send: true, alias: next };
}

export async function updateMediaAlias(
  id: string,
  alias: string | null,
): Promise<
  | { ok: true; saved: string | null; message: string }
  | { ok: false; message: string }
> {
  try {
    const res = await workbenchFetch(`/api/media/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ alias }),
    });
    if (res.ok) {
      const read = (await res.json()) as { alias?: string | null };
      const saved = read.alias ?? null;
      return {
        ok: true,
        saved,
        message: saved ? "Name saved." : "Name removed.",
      };
    }
    const err = (await res.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    return {
      ok: false,
      message: err?.error?.message ?? "Not saved. Try again.",
    };
  } catch {
    return {
      ok: false,
      message: "Not saved. Check your connection and try again.",
    };
  }
}
