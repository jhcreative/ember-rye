// The blog module's PUBLIC enhancer gate: React-free on purpose (ADR-0093 / PERF-04), the ecom
// module's shape. The public bootstrap imports this file on every public document, so it may
// import nothing but plain-DOM code, and it stays one `querySelector` until it has a hit.
//
// BACKLOG-0503: a feature post whose tag has the cover lightbox on renders its cover as a
// `<button class="tlr-post-featured-zoom">` (blog-post-body.ts). That button is the marker; the
// enhancer and the house lightbox it opens load only on a page that carries one.
export const COVER_ZOOM_MARKER = "button.tlr-post-featured-zoom[data-zoom-src]";

export function blogPageEnhance(root: Document) {
  if (!root.querySelector(COVER_ZOOM_MARKER)) return;
  return import("./cover-zoom").then((m) => m.enhanceCoverZoom(root));
}
