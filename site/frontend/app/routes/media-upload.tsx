import type { Route } from "./+types/media-upload";
import { backendErrorMessage, backendHeaders, type MediaRead } from "../lib/api.server";
import { UPLOAD_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";

// Resource route (NO default export) for the shared ImagePicker's client-side upload loop.
// The picker uploads each file with a RAW `fetch` and needs PLAIN JSON back. A route WITH a
// default export can't provide that: in React Router v7 (single fetch) a plain POST fetch to
// such a route runs the action and then returns the re-rendered HTML DOCUMENT — so the
// picker's `res.json()` throws and EVERY upload reads as "Network error — not uploaded"
// (John, 2026-07-09). A resource route returns its action's Response verbatim, so a raw
// fetch gets real JSON.
//
// Same server-side proxy to POST /api/media as the editor route's `upload-hero` intent — no
// new BACKEND endpoint, just the BFF surface a raw fetch requires. The backend stays the auth
// authority (a missing/expired cookie → 401 → surfaced as a per-file reason).
export async function action({ request, context }: Route.ActionArgs) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Malformed upload request.", media: null }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return Response.json({ error: "Choose an image to upload.", media: null }, { status: 400 });
  }
  const forwarded = new FormData();
  forwarded.append("file", file, file.name);
  forwarded.append("page_id", String(form.get("page_id") ?? ""));
  forwarded.append("name", String(form.get("name") ?? ""));
  const res = await fetch(`${context.apiUrl}/api/media`, {
    method: "POST",
    headers: backendHeaders(request),
    body: forwarded,
    signal: AbortSignal.timeout(UPLOAD_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    const reason = await backendErrorMessage(res, `Upload failed (HTTP ${res.status}).`);
    return Response.json({ error: reason, media: null }, { status: res.status });
  }
  const media = (await res.json()) as MediaRead;
  return Response.json({ error: null, media });
}
