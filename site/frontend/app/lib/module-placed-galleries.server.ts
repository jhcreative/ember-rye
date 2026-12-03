// The editor's answer to "which of this page's galleries are actually ON this page?" —
// core's half of the ECOM-GAL-01 seam.
//
// Core can see the galleries IT places: an Image block naming one by `gallery_name` in
// blocks mode, a `{{gallery.NAME}}` token in code mode. A module that owns a page's body
// places galleries core never sees, chosen in the module's own config, which core cannot
// read and must not learn to (ADR-0046 isolation — core does not know the word "commerce").
//
// So the module DECLARES what it placed and core merges the answer. Without this, choosing
// a product's gallery in the Commerce tab and then filtering the Images tab by "On this
// page" would say it is not there — the same lie the story removed from the render path,
// reappearing one tab away.
//
// SERVER-ONLY, and called from the editor loader, so the read carries the editor's session
// and sees a DRAFT product's config. The `apiFetch` handed to each module is the same
// hardened one the render seam uses: read-only, host-pinned, and scoped to the module's own
// `/api/modules/<key>/` namespace, so a module cannot use its editor read to reach an
// endpoint it has no business reading.
import { moduleApiFetchFor } from "./render-page.server";
import { editorTabPageView, type EditorTabCorePage } from "./module-editor-tab";
import type { ModuleRegistry } from "../modules/types";

/**
 * Every gallery-binding name any installed module reports it renders for this page, in
 * registry order, de-duplicated.
 *
 * A module that declares no `placedGalleryNames` contributes nothing; one that does not own
 * this page returns `[]` (the `pageJsonLd` posture — the module claims, core dispatches
 * without naming anyone). A module whose read THROWS or is unreachable contributes nothing
 * either, and that is the honest failure here: the editor's filter is a convenience over
 * content the author can see for themselves, so degrading it is right where failing the
 * whole editor load would not be. Every module is asked concurrently; one slow module does
 * not serialize the rest onto the editor's open.
 */
export async function modulePlacedGalleryNames(
  registry: ModuleRegistry,
  page: EditorTabCorePage,
  request: Request,
  apiUrl: string,
): Promise<string[]> {
  const view = editorTabPageView(page);
  const asked = Object.entries(registry).filter(([, entry]) => entry.placedGalleryNames);
  if (asked.length === 0) return [];

  const results = await Promise.all(
    asked.map(async ([moduleKey, entry]) => {
      try {
        // `preview: true` — the editor edits drafts by definition, so the module's config
        // read gets the same draft visibility the editor's own page read asked for.
        return await entry.placedGalleryNames!(view, {
          apiFetch: moduleApiFetchFor(apiUrl, request, true, moduleKey),
        });
      } catch {
        return [];
      }
    }),
  );

  return [...new Set(results.flat().filter((name) => typeof name === "string" && name !== ""))];
}
