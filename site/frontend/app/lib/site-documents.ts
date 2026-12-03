// BACKLOG-0155 — the workbench's calls for site documents: list, upload, delete. Through
// `workbenchFetch` so a dead session logs out (BACKLOG-0193) rather than reporting an empty
// list or a failed upload. Pure, so vitest reaches it (the tree has no component tests).

import type { components } from "./api/types.gen";
import { workbenchFetch } from "./session-expired";

export type SiteDocument = components["schemas"]["SiteDocumentRead"];

export interface DocumentReferrer {
  label: string;
  href: string;
}

export interface DocumentResult<T> {
  ok: boolean;
  message: string;
  value?: T;
  /** Set when a delete was refused with DOCUMENT_IN_USE — the places to unlink first. */
  referrers?: DocumentReferrer[];
}

interface ErrorBody {
  error?: { code?: string; message?: string; details?: { referrers?: DocumentReferrer[] } };
}

async function errorOf(res: Response, fallback: string): Promise<ErrorBody["error"] & { message: string }> {
  const body = (await res.json().catch(() => null)) as ErrorBody | null;
  return { ...body?.error, message: body?.error?.message ?? fallback };
}

/** Every document, newest first. `null` when the list could not be read — the caller says
 *  so, rather than showing an empty library that looks like "you have no documents". */
export async function listDocuments(): Promise<SiteDocument[] | null> {
  try {
    const res = await workbenchFetch("/api/documents", { headers: { accept: "application/json" } });
    if (!res.ok) return null;
    return (await res.json()) as SiteDocument[];
  } catch {
    return null;
  }
}

export async function uploadDocument(
  file: File,
  name: string,
  title: string,
): Promise<DocumentResult<SiteDocument>> {
  const form = new FormData();
  form.append("file", file);
  if (name.trim()) form.append("name", name.trim());
  if (title.trim()) form.append("title", title.trim());
  try {
    const res = await workbenchFetch("/api/documents", {
      method: "POST",
      body: form,
      headers: { accept: "application/json" },
    });
    if (res.ok) {
      const value = (await res.json()) as SiteDocument;
      return { ok: true, message: `Uploaded — ${value.url}`, value };
    }
    const err = await errorOf(res, `Not uploaded (HTTP ${res.status}).`);
    return { ok: false, message: err.message };
  } catch {
    return { ok: false, message: "Not uploaded — check your connection and try again." };
  }
}

export async function deleteDocument(id: string): Promise<DocumentResult<null>> {
  try {
    const res = await workbenchFetch(`/api/documents/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { accept: "application/json" },
    });
    if (res.ok) return { ok: true, message: "Deleted." };
    const err = await errorOf(res, "Not deleted — try again.");
    if (err.code === "DOCUMENT_IN_USE") {
      return { ok: false, message: err.message, referrers: err.details?.referrers ?? [] };
    }
    return { ok: false, message: err.message };
  } catch {
    return { ok: false, message: "Not deleted — check your connection and try again." };
  }
}
