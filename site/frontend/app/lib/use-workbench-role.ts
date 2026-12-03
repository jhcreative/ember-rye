import { useRouteLoaderData } from "react-router";

import type { loader as workbenchLoader } from "../routes/workbench";
import type { loader as editorLoader } from "../routes/workbench.$slug";
import type { WorkbenchRole } from "./workbench-nav";

/**
 * The signed-in role, as the Workbench layout read it from /api/auth/me (BACKLOG-0295). Null when
 * that read failed; `tabsFor(null, …)` then shows only what every role sees. The section layouts
 * use it to filter their own rows, so there is one role read per section change, not one per row.
 * The page editor is a sibling of that layout, not a child: its own loader carries the role.
 */
export function useWorkbenchRole(): WorkbenchRole | null {
  const layout = useRouteLoaderData<typeof workbenchLoader>("routes/workbench");
  const editor = useRouteLoaderData<typeof editorLoader>("routes/workbench.$slug");
  return layout?.role ?? editor?.viewerRole ?? null;
}
