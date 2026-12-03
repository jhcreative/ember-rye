// BACKLOG-0441 / BACKLOG-0454 — which editor-tier fields the page editor offers to the operator.
// The role is read once by the page editor's loader (viewer-role.server.ts) and read back here
// through the router, so a field deep in the block stack needs no prop threaded down to it.
import { useRouteLoaderData } from "react-router";

import type { WorkbenchRole } from "./workbench-nav";

/** The tiers that may choose a signup block's list or a post's date: agency, admin, editor. */
export function mayEditEditorFields(role: WorkbenchRole | null): boolean {
  // Unknown (the role read failed) shows the control: the backend still refuses an author, and
  // a missing role must not lock an editor out.
  return role !== "author";
}

/** The page editor's operator role, or null outside it (or when the read failed). */
export function useViewerRole(): WorkbenchRole | null {
  const data = useRouteLoaderData("routes/workbench.$slug") as
    | { viewerRole?: WorkbenchRole | null }
    | undefined;
  return data?.viewerRole ?? null;
}
