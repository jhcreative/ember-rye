// The editor route's revalidation rule, extracted so vitest can pin it (this tree has no
// component-test tooling). See `shouldRevalidate` in routes/workbench.$slug.tsx for the why.

/** True when the editor should NOT reload its loader: our own autosave PUT on the SAME page
 *  address. Any change of address is a different page and must reload, or the editor keeps the
 *  old page (BACKLOG-0253's first publish now answers its new slug and the editor navigates). */
export function skipEditorRevalidation(
  formMethod: string | undefined,
  currentSlug: string | undefined,
  nextSlug: string | undefined,
): boolean {
  return Boolean(formMethod && formMethod.toUpperCase() === "PUT" && currentSlug === nextSlug);
}

/**
 * True for a plain navigation (no submission) between this page's tabs: same slug, a different
 * path. The editor's loader is not re-read for it: the master form is the source of truth, and
 * React Router forces a reload of a tab navigation that starts while a fetcher PUT is out (its
 * interrupted loads), which on a post renamed by that PUT meanwhile found no row and threw the
 * author out to /workbench, dropping the save-on-leave edit (fourth cold review #2). A slug
 * change, a reload of the same address and every submission (media attach/detach, which the 0456
 * guard reads) still revalidate.
 */
export function skipTabNavigation(
  formMethod: string | undefined,
  currentSlug: string | undefined,
  nextSlug: string | undefined,
  currentPath: string,
  nextPath: string,
): boolean {
  return formMethod === undefined && currentSlug === nextSlug && currentPath !== nextPath;
}
