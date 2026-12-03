// The client-safe half of the CSS/JS scoping contract (BACKLOG-0129).
//
// PEDAGOGY — why this module exists at all:
//   Its sibling `scope.server.ts` needs `postcss` and `postcss-selector-parser` to take a
//   selector list apart correctly. Those are BUILD tools: together with their own
//   dependencies they are ~107 KB of JavaScript. A module graph does not care that
//   `scopeCss` is only ever called during SSR — importing ANY export from that module
//   from a component pulls the whole thing into the browser bundle, and that is exactly
//   what happened: `root.tsx` imported the three-line `buildSiteIife` and every public
//   visitor downloaded a CSS parser to get it (measured 2026-09-08 — 34% of
//   `public-vendor`).
//
//   So the pure string builders and the attribute names live HERE, where a component may
//   import them, and the postcss half lives behind a `.server` suffix where the bundler
//   will refuse to follow it into client code. The split is the guard; a comment asking
//   people to be careful is not.

/** The per-page region anchor. `scopeCss` and `buildIife` must agree on it. */
export const DEFAULT_SCOPE_ATTR = "data-page";

/**
 * The Text Hero code slot's scope anchor (HERO-02). Exported so the server that SCOPES
 * the buffers and the component that RENDERS the attribute name it from one place — if
 * they ever disagreed, the CSS would target an element that does not exist and the JS
 * would be handed null, both silently.
 */
export const HERO_CODE_SCOPE_ATTR = "data-hero-code";

/**
 * Wrap authored JS in an IIFE handed its region's root element.
 *
 * `attr` must match the one `scopeCss` was called with for the same buffer, or the CSS
 * and the JS would be talking about different elements.
 */
export function buildIife(js: string, slug: string, attr: string = DEFAULT_SCOPE_ATTR): string {
  return `(function(root){\n${js}\n})(document.querySelector('[${attr}="${slug}"]'));`;
}

/**
 * Wrap a SITE-scope authored JS layer in an IIFE handed the document element (ALT-02 AC-3).
 *
 * Same posture and the same trust model as `buildIife` — an IIFE so an author's `const` cannot
 * collide with anything else on the page, under the response's CSP nonce, which is the XSS
 * control here and not sanitisation (threat model T-T1).
 *
 * It is a SEPARATE function rather than `buildIife(js, someSlug)` because the root differs and
 * getting that wrong would be silent. `buildIife` hands over
 * `document.querySelector('[data-page="<slug>"]')` — a per-page region that a site layer has no
 * business being confined to, and which is simply ABSENT on any route that is not a rendered
 * page. An author's code would then run with `root === null` and quietly do nothing on exactly
 * the routes they were told it covers.
 *
 * Where it may render is NOT decided here — `alterationsMayRender` is the one emission
 * boundary (ADR-0076), and this function must not be mistaken for it.
 */
export function buildSiteIife(js: string): string {
  return `(function(root){\n${js}\n})(document.documentElement);`;
}

const SITE_IIFE_HEAD = "(function(root){\n";
const SITE_IIFE_TAIL = "\n})(document.documentElement);";

/**
 * The inverse of `buildSiteIife`, for BACKLOG-0205: on hydration the client reads the site
 * layer's JS back out of the rendered <script> (lib/in-document) instead of receiving it a
 * second time in the loader data, and must hand the renderer the value it wraps — or the
 * re-render would wrap it twice. A string that is not a site IIFE is returned unchanged.
 */
export function unwrapSiteIife(rendered: string): string {
  return rendered.startsWith(SITE_IIFE_HEAD) && rendered.endsWith(SITE_IIFE_TAIL)
    ? rendered.slice(SITE_IIFE_HEAD.length, rendered.length - SITE_IIFE_TAIL.length)
    : rendered;
}

/**
 * BACKLOG-0424 AC-1 — the body of a Blocks-mode page script: each Code block's JS in its own
 * function scope, inside the one page IIFE (`buildIife`) that hands every block the same `root`.
 *
 * Joined bare, two blocks that both declared `const x` made the WHOLE page script a
 * SyntaxError, so neither ran. In its own function, each block's top-level names are its own.
 * And each runs under its own try/catch, so a block that throws while running logs its error,
 * numbered by its place in the stack, and the next block still runs (Cesar, 2026-10-14).
 *
 * What this does not catch, by construction: a block that does not PARSE still fails the page
 * script, because the script is parsed as one unit before any of it runs. Parsing each block
 * apart would need `new Function`, which the CSP nonce rightly forbids (no `unsafe-eval`,
 * ADR-0037). Nor does it catch an error thrown later in a callback (an event handler, a
 * timer); that is the author's own code, running after this wrapper has returned.
 */
export function isolateBlockJs(parts: { js: string; block: number }[]): string {
  return parts
    .map(
      ({ js, block }) =>
        `try{(function(){\n${js}\n})();}catch(e){console.error("[tailor] code block ${block}:",e);}`,
    )
    .join("\n");
}
