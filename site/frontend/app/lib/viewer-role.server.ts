// The signed-in operator's role, for the page editor (BACKLOG-0441, BACKLOG-0454).
//
// The page editor drew every control for every role and let the backend's 403 be the answer
// (workbench.$slug.content.tsx, the hero code note). Two fields are now editor-tier on purpose
// and are shown read-only to an author instead: a Signup block's list (0441) and a post's
// Published date (0454). The backend stays the authority; this only stops the Workbench offering
// a control it will refuse.
//
// Never throws. A failed or timed-out read is `null`, and the editor then shows the controls as
// before: a missing role must not lock an editor out of their own fields.
import type { WhoAmI } from "./api.server";
import { backendHeaders } from "./api.server";
import { boundedBy, PAGE_FETCH_TIMEOUT_MS } from "./fetch-bounds";
import type { WorkbenchRole } from "./workbench-nav";

// BACKLOG-0462: the same read carries the viewer's email, which claims this tab's kept drafts
// (draft-owner.ts). One /api/auth/me, two answers.
export async function fetchViewer(
  apiUrl: string,
  request: Request,
): Promise<{ role: WorkbenchRole; email: string } | null> {
  try {
    const res = await fetch(`${apiUrl}/api/auth/me`, {
      headers: backendHeaders(request),
      signal: boundedBy(request.signal, PAGE_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const me = (await res.json()) as WhoAmI;
    return { role: me.role, email: me.email };
  } catch {
    return null;
  }
}

/** The page editor's loader fields: the role (0441/0454) and the email (0462), from one read. */
export async function fetchViewerFields(
  apiUrl: string,
  request: Request,
): Promise<{ viewerRole: WorkbenchRole | null; viewerEmail: string | null }> {
  const viewer = await fetchViewer(apiUrl, request);
  return { viewerRole: viewer?.role ?? null, viewerEmail: viewer?.email ?? null };
}
