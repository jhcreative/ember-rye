// The ONE generic module-editor-tab route (ADR-0046 §3). `/workbench/:slug/x/:tab`
// resolves the installed module whose `editorTab.id` matches `:tab` AND whose
// `claims(page)` is true, then mounts its `Component` inside the editor's outlet
// context — the same mount idiom as `workbench.$slug.module.tsx`.
//
// It is deliberately module-AGNOSTIC: no module key, no tab id, no `'commerce'` literal
// appears here. Ecom's Commerce tab and every future extension-table module's tab arrive
// through this one file, so adding a module never means core route surgery (ADR-0029).
//
// The `x/` segment is a literal namespace so a module tab id can never collide with a
// core tab path (content / media / feeds / video / module) as the tab set grows.
import { useOutletContext, useParams } from "react-router";
import { AdminSurface } from "../modules/AdminSurface";

import { claimedEditorTabs } from "../lib/module-editor-tab";
import { moduleRegistry } from "../modules/index";
import type { EditorOutletContext } from "./workbench.$slug";

export default function EditorModuleTab() {
  const { page } = useOutletContext<EditorOutletContext>();
  const { tab } = useParams();

  // Claim FIRST, then match the id: a tab id is only meaningful for a page its module
  // owns, so a hand-typed URL for a page the module does not claim is honestly "not
  // available" rather than a surface editing data that isn't there (PQ-5).
  const claimed = claimedEditorTabs(moduleRegistry, page);
  const entry = claimed.find((t) => t.id === tab);

  if (!entry) {
    return (
      <p className="tlr-admin-hint">
        That editor tab is not available for this page.
      </p>
    );
  }

  const TabComponent = entry.Component;
  return (
    <div className="tlr-admin-module">
      <AdminSurface>
        <TabComponent />
      </AdminSurface>
    </div>
  );
}
