// Module admin tab (ADR-0029, MOD-01) — mounts the installed module's author
// surface (ModuleEntry.Editor) for a page_mode='module' page. The module owns all
// CRUD; this route just resolves the Editor from the registry by the page's
// module_key. A non-module page never links here (the tab bar omits it).
import { useOutletContext } from "react-router";
import { AdminSurface } from "../modules/AdminSurface";

import { moduleRegistry } from "../modules/index";
import type { EditorOutletContext } from "./workbench.$slug";

export default function EditorModule() {
  const { page } = useOutletContext<EditorOutletContext>();
  const entry = page.module_key ? moduleRegistry[page.module_key] : undefined;
  const Editor = entry?.Editor;

  if (!Editor) {
    return (
      <p className="tlr-admin-hint">
        This page mounts a module without an editor surface.
      </p>
    );
  }
  // Pass the pillar (ADR-0047): a page-owning module (Ecom/Blog) lists + creates its
  // items as CHILD pages of THIS pillar; a self-table module (Providers) ignores these.
  return (
    <div className="tlr-admin-module">
      <AdminSurface>
        <Editor pillarSlug={page.slug} pillarId={page.id} />
      </AdminSurface>
    </div>
  );
}
