import {
  Outlet,
  redirect,
  useLoaderData,
  type ShouldRevalidateFunctionArgs,
} from "react-router";
import type { Route } from "./+types/workbench";

import { Tab } from "../components/primitives";
import { backendHeaders, type WhoAmI } from "../lib/api.server";
import { boundedBy, PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import {
  refusedSectionRedirect,
  workbenchTabsFor,
  type WorkbenchRole,
} from "../lib/workbench-nav";

// Workbench/auth chrome stylesheet (BACKLOG-0113). `app.scss` is imported by
// `root.tsx` and loads everywhere; this sheet carries the editor-only rules and
// loads ONLY on the routes that are actually the editor, so a brochure visitor
// never downloads it.
import { useClaimKeptDrafts } from "../lib/draft-owner";
import "../workbench.scss";

// /workbench — the top-level Workbench LAYOUT. The "Workbench" title + Sign out live in the
// site header in editor mode (root.tsx); this layout owns the primary Tab bar, each tab a child
// route in the <Outlet/> below. Gated upstream by the root loader (C-7).
//
// Content · Site · Users · Audience (ADR-0105, John 2026-09-29: "Primary workbench tabs should
// read in order: Content, Site, Users, Audience"). Content, Site and Audience each carry their
// own sticky secondary row; no row offers more than five (the rows live in lib/workbench-nav.ts,
// where workbench-nav.test.ts counts them). /workbench forwards to Content → Pages. Tags left the
// Pages SeamBand for Content's own row; Traffic became Audience; Alterations stays a SidePanel off
// Site → Brand. Commerce is not a tab (retired 2026-09-09 — its surfaces are the shop pillar's
// own editor tabs); if it returns it is the one conditional tab after Audience.
//
// The per-page editor (/workbench/:slug) is deliberately NOT nested here — it's a separate,
// focused editing surface with its own tabs, so you don't get two stacked tab bars when editing.
//
// The tab bar is route navigation, not save-on-navigate: these tabs switch admin sections,
// they don't persist a form (unlike the page editor's tabs).
// WHO IS LOOKING (BACKLOG-0295). The primary bar shows only the sections the signed-in role can
// use: an author sees Content only (0296 R-1: no Users either), because every Site and Audience
// endpoint refuses an author.
// Showing the tab anyway sent an author to a ledger that 403'd under a "0 alterations" empty
// state. The backend stays the authority; this is the Workbench not offering what it will refuse.
//
// A section the role can't use redirects to Content here, in the layout, so a typed or bookmarked
// /workbench/site/... never renders. A failed /api/auth/me (timeout, backend down) doesn't
// redirect — it narrows the bar to Content and leaves the backend to answer the rest.
export async function loader({ request, context }: Route.LoaderArgs) {
  let role: WorkbenchRole | null = null;
  let email: string | null = null;
  try {
    const res = await fetch(`${context.apiUrl}/api/auth/me`, {
      headers: backendHeaders(request),
      signal: boundedBy(request.signal, PAGE_FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) {
      const url = new URL(request.url);
      throw redirect(
        `/login?next=${encodeURIComponent(url.pathname + url.search)}`,
      );
    }
    if (res.ok) ({ role, email } = (await res.json()) as WhoAmI);
  } catch (err) {
    if (err instanceof Response) throw err;
  }
  if (role !== null) {
    const to = refusedSectionRedirect(new URL(request.url).pathname, role);
    if (to) throw redirect(to);
  }
  return { role, email };
}

// The layout stays mounted across its children, so React Router would not re-ask on a client
// navigation. Re-ask when the section changes, so a link into a refused section redirects too.
export function shouldRevalidate({
  currentUrl,
  nextUrl,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs): boolean {
  // Any change of address re-asks (DOD-3 L-1): re-asking only when the SECTION changed let a
  // client navigation between two subtabs of one section (Content → Feeds for an author) skip the
  // redirect. One /api/auth/me per Workbench navigation is the cost; it is a cheap, indexed read.
  return currentUrl.pathname !== nextUrl.pathname || defaultShouldRevalidate;
}

export function meta() {
  return [{ title: "Workbench" }];
}

export default function EditorLayout() {
  const { role, email } = useLoaderData<typeof loader>();
  // Before any console below restores a draft (BACKLOG-0462, draft-owner.ts).
  useClaimKeptDrafts(email);
  return (
    <div className="tlr-admin tlr-admin-tabbed tlr-workbench-list">
      <Tab label="Editor sections" items={workbenchTabsFor(role)} />

      <div className="tlr-admin-tabpanel">
        <Outlet />
      </div>
    </div>
  );
}
