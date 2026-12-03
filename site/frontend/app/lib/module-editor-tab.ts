// The editor half of ADR-0046's page-extension contract, on CORE's side of the seam.
//
// A module that owns core pages (an `extension-table` module — ADR-0040) contributes an
// `editorTab` to the page editor. Core builds its normal tab bar, then appends every
// installed module's tab whose `claims(page)` is true, and mounts them all through ONE
// generic route (`workbench.$slug.x.$tab.tsx`). Core learns NOTHING about any module:
// there is no `'commerce'` literal, no `product_ext` awareness, no per-module route file
// — the next extension module plugs into the same two functions (ADR-0029 isolation).
//
// This module is the single place the core page → `EditorPageView` projection happens, so
// the tab bar and the mount route cannot disagree about which module claims a page.
import type { ModuleEditorTab, ModuleRegistry } from "../modules/types";
import type { ListenRowView } from "../modules/listen-row-types";
import { carriesFeatureLayout, type FeatureLayoutTag } from "./feature-layout";

/** The view a module's `claims` predicate receives, derived from the contract itself
 *  rather than re-imported — the seam has exactly one owner (app/modules/types.ts). */
export type EditorTabPage = Parameters<ModuleEditorTab["claims"]>[0];

/** The core-page fields the projection reads. Structural (not `PageRead`) so this file
 *  stays free of the generated API types and of the editor route's server-only imports. */
export interface EditorTabCorePage {
  id: string;
  slug: string;
  title: string;
  page_mode: string;
  parent_slug?: string | null;
  /** BACKLOG-0501 — what the SAVED parent mounts (PageRead.parent_module_key). */
  parent_module_key?: string | null;
  /** The editor layout's resolved parent (from the page LIST, which is authoritative for
   *  placement); preferred over `parent_slug` when present. */
  _parentForWrite?: string | null;
  /** BACKLOG-0403 — the page's SAVED tags (PageRead.tags), read only for `feature_layout`, so
   *  the listen-row predicate gets the same answer here as on the public render. Optional: a
   *  caller that never asks about the listen row need not pass them (absent → off). */
  tags?: readonly FeatureLayoutTag[] | null;
}

/**
 * Project a loaded core page into the sanitized view a module's `claims` sees. The
 * canonical claim is the pillar predicate — `page.parentSlug === <module pillar>`
 * (ADR-0046 §3) — so `parentSlug` is the load-bearing field: null for a top-level page,
 * which no extension module claims.
 */
export function editorTabPageView(page: EditorTabCorePage): EditorTabPage {
  // No cast: the view is built to `EditorPageView` exactly, so if that contract grows a
  // field this function is the ONE place the compiler makes fail.
  return {
    id: page.id,
    slug: page.slug,
    title: page.title,
    pageMode: page.page_mode,
    parentSlug: page._parentForWrite ?? page.parent_slug ?? null,
  };
}

/**
 * Every installed module's editor tab that claims this page, in registry order. A module
 * without an `editorTab`, or one whose predicate says no, contributes nothing.
 */
export function claimedEditorTabs(
  registry: ModuleRegistry,
  page: EditorTabCorePage,
): ModuleEditorTab[] {
  const view = editorTabPageView(page);
  return Object.values(registry)
    .flatMap((entry) => [entry.editorTab, ...(entry.editorTabs ?? [])])
    .filter((tab): tab is ModuleEditorTab => tab != null && tab.claims(view));
}

/**
 * ECOM-REV-02 — does an installed module call this page something a visitor can review?
 * The editor's side of `reviewTarget`: the same predicate the renderer asks before it puts
 * "Add your review" on the page (render-page.server `isReviewTarget`), asked here to decide
 * whether the page's editor carries a Reviews tab. One predicate, two surfaces — a page that
 * collects reviews is a page whose reviews you can read and decide on, and never the other
 * way round. Child pages only, as every module seam is.
 */
export function isReviewTarget(registry: ModuleRegistry, page: EditorTabCorePage): boolean {
  const view = editorTabPageView(page);
  if (view.parentSlug == null) return false;
  return Object.values(registry).some((entry) => entry.reviewTarget?.(view) === true);
}

/**
 * BACKLOG-0310 — does an installed module ask for a LISTEN ROW on this page's lead Section?
 * The editor's side of `leadListenRow`: the SAME predicate the renderer asks
 * (render-page-module.server `hasLeadListenRow`), so the Content tab draws the lead Section's
 * platform CTAs as the pills the page will show. Child pages only, as every module seam is.
 */
export function hasLeadListenRow(registry: ModuleRegistry, page: EditorTabCorePage): boolean {
  // BACKLOG-0403 — plus the feature-layout fact, computed by the same helper the renderer uses.
  // From the tags the editor LOADED with: the editor's own save does not re-run its loader
  // (editor-revalidate.ts), so a feature tag added or removed on the Page tab changes this row on
  // the next RELOAD of the editor, while the public page changes at the save (Cesar's cold read,
  // 2026-10-08). A live answer from the form's tag_slugs is a follow-up in BACKLOG-0403.
  const view: ListenRowView = {
    ...editorTabPageView(page),
    // BACKLOG-0501 — the SAVED parent's key. A parent changed in this editor session keeps the
    // old key until the save reloads the page, the lag BACKLOG-0403 notes for tags.
    parentModuleKey: page.parent_module_key ?? null,
    featureLayout: carriesFeatureLayout(page.tags),
  };
  if (view.parentSlug == null) return false;
  return Object.values(registry).some((entry) => entry.leadListenRow?.(view) === true);
}
