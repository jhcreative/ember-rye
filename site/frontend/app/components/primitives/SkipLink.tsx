// BACKLOG-0415 — the skip link (PQ-6, WCAG 2.2 2.4.1 Bypass Blocks). The first focusable element
// on every public page: a keyboard or switch user jumps past the header and the primary nav
// straight into the page's <main>. A plain anchor, server-rendered, so it works with JS off and
// on brochure documents that never hydrate (ADR-0093). Hidden until focused (app.scss
// `.tlr-skip-link`); it overlays the header when shown, so it never moves the layout (CLS 0).

/** The layout's `<main>` id — the skip link's target. `tlr-` ids are reserved for chrome
 *  (an author-set Section anchor may not start with it, BACKLOG-0416). */
export const MAIN_ID = "tlr-main";

export function SkipLink() {
  return (
    <a className="tlr-skip-link" href={`#${MAIN_ID}`}>
      Skip to content
    </a>
  );
}
