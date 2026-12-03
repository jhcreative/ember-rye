// Which documents load React on the client — the ONE place that decides (ADR-0093, PERF-04).
//
// Measured on v0.9.60: the hydration entry is 178,946 B raw / 48,436 B brotli and is 97.8%
// `react-dom-client`; it costs 1,049 ms of script evaluation on a brochure page whose own
// route code is under 4 KB, and it carries a second serialized copy of the page (the loader
// data stream) that pushes a long post past an answer engine's fetch cap. A brochure page has
// nothing for that renderer to do: its interactivity is plain-DOM enhancement
// (`lib/public-enhance.ts`) and it navigates as a multi-page site (John's ruling on ADR-0093,
// 2026-09-10 — cross-document view transitions carry the branded slide).
//
// So `root.tsx` renders `<Scripts>` — and with it React Router's context script, the module
// entry, every modulepreload and the loader-data stream (`StreamTransfer` is a no-op unless
// `<Scripts>` rendered; verified in react-router 7.18.1) — only when this says the document
// needs it. React Router documents the omission as "a traditional multi-page app"; it omits the
// client runtime, it does not merely defer it.
//
// THE RULE IS AN INVERSION, and the direction is deliberate: a document HYDRATES unless it is
// known public content that places no primitive. The failure mode of a route this file has not
// heard of is therefore "pays React for nothing" (a measurable perf regression), never "a form
// that does not submit" (a broken page). A new tool route works on day one; a new public
// content route is added to `PUBLIC_CONTENT_ROUTES` when it is measured.
//
// The requirement is read out of the document being rendered, not out of a table of which
// routes may contain primitives (Cesar, ADR-0093 addendum: "there is nothing to drift from").
// `html` is the very string `page-view.tsx` puts into the DOM. `PRIMITIVE_MARKER` names the ALT-03
// mount attribute; since 1.0.1 it no longer decides hydration (side panels are plain DOM).

import type { UIMatch } from "react-router";

/** The attribute an authored primitive placement carries (ALT-03). */
export const PRIMITIVE_MARKER = "data-tlr-primitive";

/**
 * The public content routes. A leaf match on one of these is a brochure document unless its
 * data says otherwise below. `routes/tag.$slug` renders links and nothing else; the other
 * three render an authored `html` body through `page-view.tsx`.
 */
const PUBLIC_CONTENT_ROUTES: ReadonlySet<string> = new Set([
  "routes/home",
  "routes/page",
  "routes/page.child",
  "routes/tag.$slug",
]);

/** The slice of a public page's loader data this predicate reads. */
interface PublicPageData {
  html?: unknown;
  moduleKey?: unknown;
}

function pageData(data: unknown): PublicPageData {
  return data && typeof data === "object" ? (data as PublicPageData) : {};
}

/**
 * True when the document these matches render must load React on the client.
 *
 * - A match outside `PUBLIC_CONTENT_ROUTES` at the leaf → hydrates (login, workbench, ops, the
 *   password flows, and anything added later).
 * - A public content page in `module` mode → hydrates. A module's public surface (`BlogIndex`,
 *   `ProviderSearch`) is a React component with client state; making those plain-DOM is its
 *   own decision, per module, and is not this one.
 * - A public content page whose body carries an installed module's `hydrationMarker` → hydrates:
 *   public markup that module can only enhance with React (`islandMarkers`, read from the
 *   registry by root.tsx; core names no module).
 * - `data-tlr-primitive` NO LONGER hydrates (BACKLOG-0214, John 2026-10-02, amending ADR-0093
 *   ruling §1). ALT-03's side panels are native `<dialog>`s built in plain DOM by
 *   `side-panel-enhance.ts`; React bought them nothing, and on rockstarblends.com its 113 KB
 *   was most of the home page's pre-LCP bytes.
 * - Otherwise → does not. Zero React, zero stream, a multi-page document.
 *
 * `matches` is `useMatches()`; the leaf is the last entry. An error render (a 404 on a public
 * slug) has no data and resolves to "does not hydrate", which is right: that page is static.
 */
export function documentHydrates(
  matches: ReadonlyArray<Pick<UIMatch, "id" | "data">>,
  islandMarkers: ReadonlyArray<string> = [],
): boolean {
  const leaf = matches[matches.length - 1];
  if (!leaf) return true;
  if (!PUBLIC_CONTENT_ROUTES.has(leaf.id)) return true;
  const { html, moduleKey } = pageData(leaf.data);
  if (typeof moduleKey === "string" && moduleKey) return true;
  if (typeof html !== "string") return false;
  return islandMarkers.some((m) => html.includes(m));
}
