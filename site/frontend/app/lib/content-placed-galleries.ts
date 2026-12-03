// Which of a page's gallery bindings the page's OWN CONTENT renders (ECOM-GAL-01).
//
// This is the same question `render-page.server.ts` answers when it assembles a body, asked
// from the editor. The two content modes place galleries by completely different rules:
//
//   • CODE mode — `expandGalleries` places a binding only at an explicit `{{gallery.NAME}}`
//     token in the authored html. BIND-01 (2026-08-17) retired the old auto-append-if-
//     unplaced fallback (ADR-0021 Decision 6): galleries are the full SITE registry now, and
//     auto-appending every site gallery a page doesn't reference would mean every page
//     silently grew every OTHER page's galleries too. So code mode now answers the same way
//     blocks mode does — a token scan, just over html instead of the block tree.
//   • BLOCKS mode — a binding renders only where an Image block names it in `gallery_name`.
//     Blocks nest (a Section holds children), so the walk is recursive.
//
// Empty bindings are excluded in both modes: core's emitter renders "" for them (PQ-5
// honest-empty), so nothing is on the page.
//
// The third way a gallery can reach a page — a MODULE placing one from its own config — is
// invisible here by design (core does not read module config, ADR-0046). Callers union that
// in separately.
//
// EXTRACTED because two surfaces ask this and must not answer it differently: the Galleries
// band's "On this page" filter, and the Commerce tab's disclosure that a chosen product
// gallery is ALSO placed in the body. A second implementation of a correctness predicate is
// a second opinion (PQ-4).
//
// It also fixes what the one implementation got wrong. That was a substring test over
// `JSON.stringify(blocks) + html` for `"gallery_name":"NAME"`, and a substring match has no
// idea where a value ends: with bindings `hero` and `hero-2`, placing only `hero-2` made
// `hero` report as placed too, because `"gallery_name":"hero` is a prefix of both. It also
// answered blocks-mode rules on a code-mode page. Reading the values instead of the
// serialization cannot make the first mistake; branching on the mode fixes the second.
//
// Pure and DOM-free so it is testable: `frontend-react` has no jsdom and no
// component-test tooling, so logic left in a `.tsx` is testable only through Docker.

/** The binding shape this reads — structural, so the editor's form rows and the API's
 *  bindings both satisfy it without either type crossing into the other. */
export interface GalleryBindingLike {
  name?: string | null;
  items?: readonly unknown[] | null;
}

/** Collect every `gallery_name` value anywhere in the block tree, at any depth. Walks
 *  unknown-shaped data rather than the generated block union on purpose: this keeps working
 *  when a new block type carries a gallery reference, without being edited. */
function galleryNamesInBlocks(node: unknown, found: Set<string>): void {
  if (Array.isArray(node)) {
    for (const child of node) galleryNamesInBlocks(child, found);
    return;
  }
  if (node === null || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === "gallery_name" && typeof value === "string" && value !== "") {
      found.add(value);
      continue;
    }
    galleryNamesInBlocks(value, found);
  }
}

/** Every `{{gallery.NAME}}` token in an authored Code-mode html buffer — the single-tag
 *  placeholder `gallery-render.ts` expands, no `#`/`^`/close pair unlike a feed loop. The
 *  one implementation of this scan: `render-page.server.ts` reuses it at render time so the
 *  editor's "On this page" filter and the actual render can never disagree (PQ-4). */
export function galleryTokenNamesInHtml(html: string | null | undefined): Set<string> {
  const names = new Set<string>();
  const re = /\{\{gallery\.([a-z][a-z0-9_-]*)\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html ?? ""))) names.add(m[1]);
  return names;
}

/**
 * The names of this page's gallery bindings that the page's own content renders.
 *
 * Only names that correspond to a real, non-empty binding are returned — the caller is
 * asking "is this binding on the page?", so a block referencing a gallery that no longer
 * exists is simply not an answer to that question.
 */
export function galleriesPlacedInContent(
  contentMode: string | null | undefined,
  html: string | null | undefined,
  blocks: unknown,
  bindings: readonly GalleryBindingLike[] | null | undefined,
): Set<string> {
  const nonEmpty = (bindings ?? []).filter(
    (b): b is GalleryBindingLike & { name: string } =>
      typeof b?.name === "string" && b.name !== "" && (b.items?.length ?? 0) > 0,
  );
  if (nonEmpty.length === 0) return new Set<string>();

  const referenced =
    contentMode === "blocks" ? new Set<string>() : galleryTokenNamesInHtml(html);
  if (contentMode === "blocks") galleryNamesInBlocks(blocks, referenced);

  return new Set(nonEmpty.map((b) => b.name).filter((name) => referenced.has(name)));
}
