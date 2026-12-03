// The brand mark's served URL, at a size a browser can actually use.
//
// The mark is uploaded at whatever size the client's designer exported. Bloom's is 776×528,
// and it was served AS-IS to every visitor: Lighthouse measured 33,074 B arriving for an
// element painted at 96×65, ~98% of it wasted. Worse, React 19 auto-preloads the header
// `<img>`, so those bytes were `rel=preload as=image` — competing with the LCP hero for
// bandwidth on the critical path rather than merely wasting some of it.
//
// ONE WIDTH FOR EVERY CONSUMER, and that is the load-bearing decision here.
//
// The two call sites paint at different sizes — the hero mark is 96px CSS
// (`--hero-identity-mark`), the header mark is 32px — so per-site widths look obviously
// right. They are not: `:root[data-hero-mode] .tlr-site-header` is `display: none`, NOT
// unmounted, so on a hero page BOTH <img> elements are in the DOM and a browser fetches
// both. Two widths would mean two downloads of the same mark on exactly the pages that can
// least afford it. One URL is one fetch and one cache entry.
//
// 192 = the largest real need (96px CSS at DPR 2) and it covers the 32px header slot to
// DPR 6. It is in the server's ICON_VARIANT_WIDTHS allowlist; an unlisted width would
// silently serve the original, which is the failure this file exists to prevent.
const MARK_WIDTH = 192;

/**
 * Append the rendition width to a brand-mark URL.
 *
 * An SVG mark needs no help — it is resolution-independent, and the server deliberately
 * refuses to rasterise one — but it costs nothing to pass the parameter, because an
 * unrenderable source falls through to the original on the serve side. Keeping ONE rule here
 * rather than branching on the extension means the two call sites cannot disagree, which is
 * the whole reason the double-fetch above is possible in the first place.
 */
export function markSrc(url: string | null | undefined): string | null {
  if (!url) return null;
  return `${url}${url.includes("?") ? "&" : "?"}w=${MARK_WIDTH}`;
}
