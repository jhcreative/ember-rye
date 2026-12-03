// Which 404 rows can a redirect fix (BACKLOG-0265 S4)? Its own module, apart from redirect.ts,
// so the route chunk imports this one function and the lazy "Add redirect" panel carries the
// rest (the validator and the skip words).

/**
 * D-34: a redirect only helps a PAGE 404 (the resolver runs where a page fetch 404'd,
 * `routes/retired.tsx`). A last segment with an extension is a file, and a redirect to a page
 * wouldn't fix it — offering one would be a trap. An extension is a dot plus 1–8 letters or
 * digits ENDING the last segment, so a dotted slug ("some.post-title") stays a page.
 */
export function isPageShaped(path: string): boolean {
  const last = path.replace(/\/+$/, "").split("/").pop() ?? "";
  return !/\.[A-Za-z0-9]{1,8}$/.test(last);
}

/**
 * Offer "Add redirect" only where the redirect map could accept the path: page-shaped AND a
 * plain site path (one leading "/", no whitespace, control character or backslash). A scanner
 * that 404'd on `/<img src=x onerror=…>` gets no button that the server would refuse — the
 * same rules `validateSitePath` (redirect.ts) and `schemas/redirects.py` apply, restated here
 * so the route chunk doesn't import the lazy panel's module.
 */
export function canRedirect(path: string): boolean {
  return isPageShaped(path) && /^\/(?!\/)[^\s\\\x00-\x1f\x7f]*$/.test(path);
}
