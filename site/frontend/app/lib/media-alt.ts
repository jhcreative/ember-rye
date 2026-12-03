// BACKLOG-0251 — a library image's alt can be written after upload. The one write, and the
// pure rules the field applies before it (kept here so vitest can reach them: this tree has
// no component-test tooling, so UI logic that matters lives in app/lib).

import { workbenchFetch } from "./session-expired";

/** The server's bound (MediaUpdate.alt, migration 0057's CHECK). */
export const MEDIA_ALT_MAX = 300;

/** What the field would send for a draft, or why it would not. Blank means "clear" (null),
 *  never an empty string; an unchanged draft sends nothing. */
export function altDraft(
  draft: string,
  saved: string | null,
): { send: false; reason: "unchanged" | "too-long" } | { send: true; alt: string | null } {
  const next = draft.trim() || null;
  if (next !== null && next.length > MEDIA_ALT_MAX) return { send: false, reason: "too-long" };
  if (next === (saved?.trim() || null)) return { send: false, reason: "unchanged" };
  return { send: true, alt: next };
}

export interface UpdateMediaAltResult {
  ok: boolean;
  alt: string | null;
  message: string;
}

export async function updateMediaAlt(
  id: string,
  alt: string | null,
): Promise<UpdateMediaAltResult> {
  try {
    const res = await workbenchFetch(`/api/media/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ alt }),
    });
    if (res.ok) {
      const body = (await res.json()) as { alt?: string | null };
      return { ok: true, alt: body.alt ?? null, message: "Alt text saved." };
    }
    const body = (await res.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    return { ok: false, alt, message: body?.error?.message ?? "Not saved — try again." };
  } catch {
    return { ok: false, alt, message: "Not saved — check your connection and try again." };
  }
}
