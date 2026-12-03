// BACKLOG-0450 AC-3 — a browser never sits on a React Router `.data` URL.
//
// `<path>.data` is React Router's single-fetch DATA request for `<path>`: what a client
// navigation fetches, never a page. John landed on one signed in on rockstarblends.com
// (`/workbench/<slug>/content.data`, 2026-10-22) and got a broken "Page not found". Two doors
// lead there, and each has its own guard:
//
//   1. A TOP-LEVEL navigation to the `.data` URL (typed, reloaded, restored from history). The
//      server answers it as data (turbo-stream text), so the guard is in server.js, before React
//      Router: 302 to the page. server.js is plain JS that the image copies alone, so it carries
//      a mirror of `dataUrlPagePath` below; data-url-navigation.test.ts runs the same table
//      against both, so the two cannot drift.
//   2. A CLIENT navigation whose location ends in `.data` (the hydrated router itself sitting on
//      that path). It fetches `<path>.data.data`, which matches no route but the not-found
//      splats, so their loaders (retired.tsx, workbench.not-found.tsx) send it on with
//      `dataUrlPagePath` too.
//
// WHAT THE NORMALIZATION DEFENDS AGAINST (Orly, AC-3): this is a redirect built from the
// request's own path, so it must never become an open redirect. The answer is a same-origin
// PATH, never a URL: leading slashes and backslashes collapse to one `/`, because
// `//evil.example` (and `/\evil.example`, which browsers read the same way) is a
// scheme-relative URL to another host. A path carrying a control character or a space is not
// redirected at all: browsers strip tab and newline when they parse a Location, so
// `/\t/evil.example` would become `//evil.example` after the check had passed. The router's own
// `_routes` parameter is dropped; every other query parameter is kept.

const DATA_SUFFIX = ".data";
// React Router's name for the root's data request (`/` has no last segment to suffix).
const ROOT_DATA = "/_root.data";
// C0 controls, space and DEL. A raw one in a request path is refused here rather than trusted.
const hasUnsafeChar = (s: string) =>
  [...s].some((c) => c.charCodeAt(0) <= 0x20 || c.charCodeAt(0) === 0x7f);

/**
 * The page a `.data` URL is the data for, as a same-origin path plus query, or null when
 * `pathname` is not a `.data` URL (or is one this refuses to redirect).
 */
export function dataUrlPagePath(pathname: string, search: string): string | null {
  if (!pathname.endsWith(DATA_SUFFIX)) return null;
  if (hasUnsafeChar(pathname)) return null;
  const page = pathname === ROOT_DATA ? "/" : pathname.slice(0, -DATA_SUFFIX.length);
  const path = `/${page.replace(/^[/\\]+/, "")}`;
  const params = new URLSearchParams(search);
  params.delete("_routes");
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

/**
 * Is this request the browser opening a document, not a fetch? `Sec-Fetch-Mode: navigate` when
 * the browser sends Fetch Metadata (every current one does); without it, an `Accept` that asks
 * for HTML. React Router's own data fetch sends neither (`cors` / `*\/*`), so it is untouched.
 */
export function isTopLevelNavigation(headers: {
  readonly "sec-fetch-mode"?: string | undefined;
  readonly accept?: string | undefined;
}): boolean {
  const mode = headers["sec-fetch-mode"];
  if (mode) return mode === "navigate";
  return (headers.accept ?? "").includes("text/html");
}
