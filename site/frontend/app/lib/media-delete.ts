// BACKLOG-0198 — the Images tab's two calls: what names each upload, and delete one.
// Through `workbenchFetch` so a dead session logs out (BACKLOG-0193) rather than reporting
// an empty library or a failed delete.

import { workbenchFetch } from "./session-expired";

export interface MediaReferrer {
  kind: string;
  label: string;
  href: string | null;
}

/** Every named media id → what names it. Ids nothing names are ABSENT. `{}` on any
 *  failure other than a dead session — an unknown answer offers no Delete, which is the
 *  safe reading (the server still refuses an in-use delete regardless). */
export async function fetchMediaInUse(): Promise<
  Record<string, MediaReferrer[]>
> {
  try {
    const res = await workbenchFetch("/api/media/in-use", {
      headers: { accept: "application/json" },
    });
    if (!res.ok) return {};
    return (await res.json()) as Record<string, MediaReferrer[]>;
  } catch {
    return {};
  }
}

export interface DeleteMediaResult {
  ok: boolean;
  message: string;
  /** Set when the server refused with MEDIA_IN_USE — the places to unpick. */
  referrers?: MediaReferrer[];
}

export async function deleteMedia(id: string): Promise<DeleteMediaResult> {
  try {
    const res = await workbenchFetch(`/api/media/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { accept: "application/json" },
    });
    if (res.ok) return { ok: true, message: "Deleted." };
    const body = (await res.json().catch(() => null)) as {
      error?: {
        code?: string;
        message?: string;
        details?: { referrers?: MediaReferrer[] };
      };
    } | null;
    const message = body?.error?.message ?? "Not deleted — try again.";
    if (body?.error?.code === "MEDIA_IN_USE") {
      return {
        ok: false,
        message,
        referrers: body.error?.details?.referrers ?? [],
      };
    }
    return { ok: false, message };
  } catch {
    return {
      ok: false,
      message: "Not deleted — check your connection and try again.",
    };
  }
}
