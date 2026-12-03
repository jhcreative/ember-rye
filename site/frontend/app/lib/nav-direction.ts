// Page-transition direction detection (MOTION-01).
//
// Two inputs decide the slide direction, by navigation KIND (Pointer L/R = forward/back,
// ADR-0019):
//
//   • Browser back/forward buttons (a POP) → the HISTORY INDEX. React Router keeps a
//     monotonic index in `history.state` (`{ usr, key, idx }`); a lower next index is a Back,
//     an equal-or-higher one is forward. This is the browser's own sense of direction and we
//     honor it verbatim.
//   • A link / menu click (a PUSH, or a REPLACE) → the HIERARCHY DEPTH of the destination.
//     The history index can't express "up": every click is a new entry, so index-only makes
//     every click read forward — but navigating from a child page UP to a pillar (or across
//     to a shallower pillar) is conceptually a Back move and should slide that way (John,
//     manual testing 2026-07-16). Depth = path-segment count (`/pillar/child` = 2,
//     `/pillar` = 1, home = 0); a shallower destination slides back, deeper-or-lateral
//     slides forward.
//
// The resolved direction is stamped on `html[data-nav-direction]`, which the document-level
// `::view-transition-*` CSS reads.

export type NavDirection = "forward" | "back";

// React Router's navigation action for the current location.
export type NavAction = "POP" | "PUSH" | "REPLACE";

/**
 * Resolve the slide direction from two history indices — the BACK/FORWARD-BUTTON path. A
 * strictly lower next index is a Back navigation; equal-or-higher is forward.
 */
export function directionFromIndices(prev: number, next: number): NavDirection {
  return next < prev ? "back" : "forward";
}

/** Hierarchy depth of a public path = its non-empty segment count. `/` → 0, `/services` → 1,
 *  `/services/web-design` → 2. The pillar/child model maps straight onto path depth (UPM). */
export function pathDepth(pathname: string): number {
  return pathname.split("/").filter(Boolean).length;
}

/**
 * The full rule. A POP (browser back/forward) follows the history index — the browser's own
 * direction, retained verbatim. A PUSH/REPLACE (a link or menu click) follows hierarchy
 * depth: a destination SHALLOWER than where we were reads as Back (child → pillar, or a
 * child of one pillar → another pillar), deeper-or-lateral reads as forward.
 */
export function resolveDirection(args: {
  action: NavAction;
  prevIndex: number;
  nextIndex: number;
  prevPath: string;
  nextPath: string;
}): NavDirection {
  if (args.action === "POP") {
    return directionFromIndices(args.prevIndex, args.nextIndex);
  }
  return pathDepth(args.nextPath) < pathDepth(args.prevPath) ? "back" : "forward";
}

/**
 * Read React Router's monotonic history index (`history.state.idx`). Returns 0 when absent
 * — server render (no `window`), the very first entry, or a history entry not created by the
 * router. Impure by nature; the pure decisions live in the functions above.
 */
export function readHistoryIndex(): number {
  if (typeof window === "undefined") return 0;
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === "number" ? idx : 0;
}

// ── Cross-document navigation (ADR-0093 option A, John 2026-09-10) ─────────────────────────
//
// A brochure document has no client router, so the branded slide (MOTION-01) rides the
// browser's CROSS-DOCUMENT view transition instead: both documents opt in with
// `@view-transition { navigation: auto }` (root.tsx emits it on public documents), and the NEW
// document's stylesheet animates both snapshots — so it is the new document that has to stamp
// `html[data-nav-direction]`, and it has to do so in `pagereveal`, which fires before its first
// render opportunity. The direction comes from the Navigation API's `activation`: `traverse`
// is the browser's own back/forward (follow the history index, exactly as POP does above), and
// `push`/`replace` is a link (follow hierarchy depth, exactly as PUSH does).

/** The Navigation API's `navigationType` on a cross-document activation. */
export type ActivationType = "push" | "replace" | "reload" | "traverse";

/**
 * Map an activation to the slide direction, or `null` for the cases that get no slide: a
 * reload, and a first document with nothing to come from. PURE — the `pagereveal` wiring
 * below is the only impure part.
 */
export function directionFromActivation(args: {
  navigationType: ActivationType | null | undefined;
  fromIndex: number | null;
  toIndex: number;
  fromPath: string | null;
  toPath: string;
}): NavDirection | null {
  if (args.fromPath === null || args.fromIndex === null) return null;
  if (args.navigationType === "reload" || !args.navigationType) return null;
  return resolveDirection({
    action: args.navigationType === "traverse" ? "POP" : "PUSH",
    prevIndex: args.fromIndex,
    nextIndex: args.toIndex,
    prevPath: args.fromPath,
    nextPath: args.toPath,
  });
}

/**
 * The INLINE script that stamps `html[data-nav-direction]` in `pagereveal` — emitted by
 * `root.tsx` in `<head>` of every public document, with the page nonce.
 *
 * Inline, not part of the bootstrap module, for a timing reason that was found on the first
 * instance: `pagereveal` fires at the new document's first rendering opportunity, and a
 * `<script type="module">` at the end of `<body>` is fetched asynchronously and runs AFTER
 * that — its listener was attached to an event that had already fired, and no slide ran.
 * The alternative, `blocking="render"` on the bootstrap, would put a network fetch on the
 * critical rendering path of every brochure page to save ten lines. So the ten lines are
 * here, and `nav-direction.test.ts` executes this string against `directionFromActivation`
 * on the same inputs so the two cannot drift — the inline copy IS the pure function, checked.
 *
 * `traverse` → the history index (POP); `push`/`replace` → hierarchy depth (PUSH); a reload
 * or a first document → no direction. An entry with no `url` (the Navigation API withholds
 * cross-origin URLs) → no direction, rather than a `new URL(null)` throw in the handler on
 * every arrival from another site (Orly, DOD-3). Browsers without the Navigation API never reach the
 * stamp, and never run a cross-document transition either — the plain load MOTION-01 promised.
 */
export const NAV_DIRECTION_INLINE =
  'addEventListener("pagereveal",function(){' +
  "var a=navigation&&navigation.activation;if(!a||!a.from||!a.from.url||!a.entry.url||a.navigationType==='reload')return;" +
  "var d=function(p){return new URL(p).pathname.split('/').filter(Boolean).length};" +
  "var dir=a.navigationType==='traverse'?(a.entry.index<a.from.index?'back':'forward')" +
  ":(d(a.entry.url)<d(a.from.url)?'back':'forward');" +
  'document.documentElement.setAttribute("data-nav-direction",dir)});';
