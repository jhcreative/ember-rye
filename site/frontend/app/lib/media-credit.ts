// BACKLOG-0342 — a library image's caption and credit (with the credit's link), written beside its
// alt and shown under a post's cover. The pure rules the field applies before the one write live
// here so vitest can reach them (this tree has no component-test tooling), as media-alt.ts does.

import { safeHrefClient } from "./section/href-client";
import { workbenchFetch } from "./session-expired";

/** The server's bounds (core/media_meta.py MEDIA_TEXT_MAX, migration 0063's CHECKs). */
export const MEDIA_CREDIT_MAX = { caption: 300, credit: 200, credit_url: 2048 } as const;

export interface MediaCredit {
  caption: string | null;
  credit: string | null;
  credit_url: string | null;
}

type Field = keyof MediaCredit;

/**
 * What the field would send for these drafts, or the first reason it can't: only the fields that
 * CHANGED (the PATCH writes only what it is sent), blank meaning "clear" (null, never ""). The
 * link passes the same allow-list the server applies (https:// or a site path), so a refusal is
 * said here rather than by a 422 after Save.
 */
export function creditDraft(
  draft: Record<Field, string>,
  saved: MediaCredit,
):
  | { send: false; reason: "unchanged" }
  | {
      send: false;
      reason: "too-long" | "bad-link" | "link-without-credit";
      field: Field;
      message: string;
    }
  | { send: true; body: Partial<MediaCredit> } {
  const body: Partial<MediaCredit> = {};
  for (const field of Object.keys(MEDIA_CREDIT_MAX) as Field[]) {
    const next = draft[field].trim() || null;
    if (next !== null && next.length > MEDIA_CREDIT_MAX[field]) {
      return {
        send: false,
        reason: "too-long",
        field,
        message: `At most ${MEDIA_CREDIT_MAX[field]} characters.`,
      };
    }
    if (field === "credit_url" && next !== null) {
      const checked = safeHrefClient(next);
      if (!checked.ok) return { send: false, reason: "bad-link", field, message: checked.message };
    }
    if (next !== (saved[field]?.trim() || null)) body[field] = next;
  }
  // A link shows only as the credit's link, so a link with no credit would save and do nothing
  // on the page (cold review N9): say so instead.
  if (draft.credit_url.trim() && !draft.credit.trim()) {
    return {
      send: false,
      reason: "link-without-credit",
      field: "credit",
      message: "Add the credit this link belongs to.",
    };
  }
  return Object.keys(body).length === 0 ? { send: false, reason: "unchanged" } : { send: true, body };
}

export async function updateMediaCredit(
  id: string,
  body: Partial<MediaCredit>,
): Promise<{ ok: true; saved: MediaCredit; message: string } | { ok: false; message: string }> {
  try {
    const res = await workbenchFetch(`/api/media/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const read = (await res.json()) as Partial<MediaCredit>;
      return {
        ok: true,
        saved: {
          caption: read.caption ?? null,
          credit: read.credit ?? null,
          credit_url: read.credit_url ?? null,
        },
        message: "Caption and credit saved.",
      };
    }
    const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    return { ok: false, message: err?.error?.message ?? "Not saved — try again." };
  } catch {
    return { ok: false, message: "Not saved — check your connection and try again." };
  }
}
