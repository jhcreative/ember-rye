// The site-settings read and save, shared by the two routes that edit `site_settings` through
// the one ContactForm: Site (Brand · Contact) and Audience → Settings (Email · Analytics ·
// Social). Moved verbatim out of workbench.site.tsx when the Audience section left Site
// (ADR-0105), so the gate, the timeout and the honest failure are one implementation.

import { data, redirect } from "react-router";

import {
  backendErrorMessage,
  backendHeaders,
  type SiteSettingsRead,
  type SiteSettingsUpdate,
} from "./api.server";
import { boundedBy, PAGE_FETCH_TIMEOUT_MS } from "./fetch-bounds";

export type SiteSettingsSaveResult = { error: string | null };

/**
 * The settings, read behind a real session check. `next` is where /login returns the editor.
 *
 * GATE ON AN ENDPOINT THAT ACTUALLY REQUIRES A SESSION (John, 2026-08-04 — "payment surface
 * isn't loading"). `/api/site-settings` is PUBLIC and answers 200 to an anonymous caller, so a
 * 401 from it can never fire; a lapsed session (the session is 15 minutes) would render the tab
 * in full with every client-side fetch 401ing behind it. A gate that cannot fail is not a gate
 * (PQ-5).
 *
 * The signal MATTERS here, and so does the catch. React Router aborts a navigation's loaders
 * the moment a newer navigation starts — clicking a second tab before the first settles is the
 * ordinary case. Without the signal this fetch keeps running against a dead navigation; without
 * the catch its AbortError escapes as an unhandled rejection (John, 2026-08-04). A failed or
 * aborted check must never redirect: React Router is already discarding this result, and
 * redirecting on it would bounce a signed-in editor to /login mid-click.
 */
export async function loadSiteSettings(request: Request, apiUrl: string, next: string) {
  let unauthenticated = false;
  try {
    const auth = await fetch(`${apiUrl}/api/auth/me`, {
      headers: backendHeaders(request),
      signal: boundedBy(request.signal, PAGE_FETCH_TIMEOUT_MS),
    });
    unauthenticated = auth.status === 401;
  } catch {
    unauthenticated = false;
  }
  if (unauthenticated) throw redirect(`/login?next=${next}`);

  const res = await fetch(`${apiUrl}/api/site-settings`, {
    headers: backendHeaders(request),
    signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
  });
  if (res.status === 401) throw redirect(`/login?next=${next}`);
  // The migration seeds the row, so a healthy instance always returns it; if the read fails we
  // surface that rather than render an empty form pretending all-OK.
  if (!res.ok) {
    return {
      settings: null as SiteSettingsRead | null,
      loadError: `Couldn’t load site settings (HTTP ${res.status}).` as string | null,
    };
  }
  return { settings: (await res.json()) as SiteSettingsRead, loadError: null as string | null };
}

/** The ContactForm's client-JSON save (ADR-0017): forwards the PUT with the cookie. */
export async function putSiteSettings(request: Request, apiUrl: string, next: string) {
  const payload = (await request.json()) as SiteSettingsUpdate;
  const res = await fetch(`${apiUrl}/api/site-settings`, {
    method: "PUT",
    headers: backendHeaders(request, true),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
  });
  if (res.status === 401) throw redirect(`/login?next=${next}`);
  if (!res.ok) {
    return data<SiteSettingsSaveResult>(
      { error: await backendErrorMessage(res, `Save failed (HTTP ${res.status}).`) },
      { status: res.status },
    );
  }
  return { error: null } satisfies SiteSettingsSaveResult;
}
