// The item-shaped editor, on CORE's side of the seam (ADR-0047 §4, MOD-ADMIN-02).
//
// When the editor opens one of a page-owning module's ITEMS (a child of its pillar), core
// shapes the editor to the item: a calibrated tab set, the item's noun on the settings tab,
// and — in the Page tab — the suppression of the generic layout options the fixed template
// makes inert. All of it keys on ONE generic predicate (is this page a child of a
// `page_mode='module'` pillar? — the MOD-ADMIN-01 `isModuleChild`) plus what the OWNING
// module DECLARES (`itemEditor` + `adminLabel`). Core names no module, no tab id belongs to
// a module, no extension table appears — the same ADR-0046 isolation MOD-ADMIN-01 held for
// the tree/console (AC-MA2.07). The next page-owning module gets an item-shaped editor by
// declaring `itemEditor`, with zero change here.

import type { PageListItem } from "./api.server";
import { isModuleChild, modulePillarSlugs } from "./page-tree";
import type { ModuleRegistry } from "../modules/types";

/** The resolved calibration for the item being edited (null when it is not a module item).
 *  Carries only what the editor surfaces need — the noun (relabels), the list label + pillar
 *  slug (the "◂ Products" back affordance), and the ordered core tab ids. Serialisable, so it
 *  rides the editor loader's data to the root breadcrumb + the Page tab. */
export interface ItemEditorCalibration {
  /** The owning module's registry key (e.g. "blog") — how the editor looks the owner up
   *  to render its optional `ItemAside` (BLOG-11). Already known here (the resolver reads the
   *  pillar's module_key), so it is carried forward rather than re-derived downstream. */
  moduleKey: string;
  /** Singular item noun ("Product"/"Post") — relabels the settings tab + its "Page …" fields. */
  noun: string;
  /** The module's plural list name (`adminLabel`, e.g. "Products") — the back-affordance text. */
  listLabel: string;
  /** The module pillar's slug — the back affordance targets its console tab. */
  pillarSlug: string;
  /** The CORE editor tab ids this item shows, in order (the module's declared set). */
  coreTabs: string[];
  /** BACKLOG-0454 — the item has a Published date (the module's `itemEditor.dated`). */
  dated: boolean;
}

/**
 * Resolve the item-editor calibration for the page being edited, or null if it is not a
 * module item. Generic (AC-MA2.07): it uses the MOD-ADMIN-01 predicate to decide "is this a
 * module child?", then reads the OWNING pillar's `module_key` (data on the page row) to look
 * up the module's declared `itemEditor` + `adminLabel`. No module name, no tab literal, no
 * extension table enters here.
 *
 * `registry` is passed in (not imported) so this stays a pure function the unit tests drive
 * with a fake registry — in the template baseline the real registry is `{}` (modules are
 * scaffold-injected), so a closed-over global could never be exercised.
 */
export function resolveItemEditor(
  registry: ModuleRegistry,
  pages: readonly PageListItem[],
  page: PageListItem,
): ItemEditorCalibration | null {
  // The generic predicate — reused verbatim from MOD-ADMIN-01. A top-level page, or a child
  // of a normal pillar, is not a module item and gets the generic editor.
  if (!isModuleChild(page, modulePillarSlugs(pages))) return null;
  // isModuleChild guarantees parent_slug names a module pillar; resolve that pillar for its
  // module_key (the pillar is top-level, by the one-level rule).
  const pillar = pages.find((p) => p.slug === page.parent_slug && p.parent_slug == null);
  if (!pillar || !pillar.module_key) return null;
  const owner = registry[pillar.module_key];
  if (!owner || !owner.itemEditor) return null;
  return {
    moduleKey: pillar.module_key,
    noun: owner.itemEditor.noun,
    listLabel: owner.adminLabel ?? owner.itemEditor.noun,
    pillarSlug: pillar.slug,
    coreTabs: owner.itemEditor.coreTabs,
    dated: owner.itemEditor.dated === true,
  };
}

/** One editor tab: its id, human label, and route. */
export interface EditorTabSpec {
  id: string;
  label: string;
  to: string;
}

// The CORE tab registry: id → its label + route suffix under `/workbench/:slug`. The item's
// tab SET (which of these, in what order) is the module's to declare; this map — core's — is
// how core renders each declared id. Naming a tab here is NOT naming a module (every module
// draws from the same core tabs); the "commerce" tab is a module's own `editorTab`, not here.
const CORE_TAB_ROUTE: Record<string, { label: string; path: string }> = {
  page: { label: "Page", path: "" }, // the index route = the settings tab
  content: { label: "Content", path: "/content" },
  images: { label: "Images", path: "/media" },
  feeds: { label: "Feeds", path: "/feeds" },
};

/**
 * The item editor's CORE tabs (ADR-0047 §4): the module's declared `coreTabs`, in order,
 * each mapped to its core route, with the `page` (settings) tab RELABELLED to the item noun
 * (AC-MA2.03). An unknown id degrades to a `/id` route rather than throwing. The module's own
 * contributed tab (Commerce) is appended by the caller via `claimedEditorTabs`, not here.
 */
export function itemCoreTabs(
  calibration: ItemEditorCalibration,
  slug: string,
): EditorTabSpec[] {
  return calibration.coreTabs.map((id) => {
    const route = CORE_TAB_ROUTE[id] ?? { label: id, path: `/${id}` };
    return {
      id,
      label: id === "page" ? calibration.noun : route.label,
      to: `/workbench/${slug}${route.path}`,
    };
  });
}
