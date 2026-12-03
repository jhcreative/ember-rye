// Listen links (BACKLOG-0310) — which podcast/audio platform a CTA points at, and that
// platform's icon. ONE source for both surfaces that draw a listen pill: the public render
// (`section-render.ts` `renderCta`, an HTML string) and the editor (`ListenIcon.tsx`, React).
// Both read the SAME element table below, so the two cannot draw different marks.
//
// PURE and dependency-free: no DOM, no React, no network. The icons are Tailor's own line
// drawings — a neutral, monochrome rendering of each platform's mark on a 24-unit grid, drawn
// in `currentColor` so the pill's label colour (the brand primary, AA on white) colours the
// icon too. No platform artwork is fetched or bundled; nothing here is a trademark file.
//
// SECURITY: nothing author-controlled reaches the SVG. The platform is a CLOSED enum chosen by
// `platformOf`, and every attribute value below is a literal in this file — the href itself is
// only ever READ here (parsed for its host), never echoed.

export type ListenPlatform =
  | "spotify"
  | "apple-podcasts"
  | "audible"
  | "youtube";

/** Every platform, in a stable order (tests and docs iterate it). */
export const LISTEN_PLATFORMS: readonly ListenPlatform[] = [
  "spotify",
  "apple-podcasts",
  "audible",
  "youtube",
];

// The second-level labels a country TLD sits under (`co.uk`, `com.au`, `co.jp`). Enough to read
// `audible.co.uk` / `amazon.com.au` as Audible without a public-suffix list, and narrow enough
// that `audible.evil.com` is NOT read as one (`evil` is not in this set).
const SECOND_LEVEL = new Set(["co", "com"]);

/** True when `host` is `<brand>.<tld>` or `<brand>.<co|com>.<cc>`, with any subdomains in front. */
function isBrandHost(labels: string[], brand: string): boolean {
  const at = labels.lastIndexOf(brand);
  if (at < 0) return false;
  const rest = labels.slice(at + 1);
  if (rest.length === 1) return rest[0].length >= 2;
  if (rest.length === 2)
    return SECOND_LEVEL.has(rest[0]) && rest[1].length === 2;
  return false;
}

/** `host` is `domain` or a subdomain of it — label-aligned, so `notspotify.com` never matches. */
function isHostOrSub(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * The listen platform an href points at, or null. Keyed on the URL's HOST only (never on a
 * substring of the whole href, which `https://example.com/?u=open.spotify.com` would fool):
 *
 *   spotify         spotify.com and its subdomains (open.spotify.com)
 *   apple-podcasts  podcasts.apple.com and its subdomains (not music.apple.com)
 *   audible         audible.* and amazon.* (audible.com, audible.co.uk, music.amazon.com …)
 *   youtube         youtube.com and its subdomains, youtu.be
 *
 * Case-insensitive (the URL parser lowercases the host), robust to a trailing dot and to
 * surrounding whitespace. A relative path, a fragment, an unparseable string or a non-http
 * scheme is null — there is no host to be a platform.
 */
export function platformOf(
  href: string | null | undefined,
): ListenPlatform | null {
  const raw = (href ?? "").trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return null;
  if (isHostOrSub(host, "spotify.com")) return "spotify";
  if (isHostOrSub(host, "podcasts.apple.com")) return "apple-podcasts";
  if (isHostOrSub(host, "youtube.com") || isHostOrSub(host, "youtu.be"))
    return "youtube";
  const labels = host.split(".");
  if (isBrandHost(labels, "audible") || isBrandHost(labels, "amazon"))
    return "audible";
  return null;
}

/**
 * One SVG child element: its tag and its attributes (names valid in both HTML and React, so the
 * string and the React renderings stay byte-identical). `fill`, `stroke` and `transform` are
 * per-element: a mark is the platform's coloured ground plus a white glyph on it.
 */
type Paint = { fill?: string; stroke?: string; transform?: string };
export type IconElement =
  | ({ tag: "path"; d: string } & Paint)
  | ({ tag: "circle"; cx: number; cy: number; r: number } & Paint)
  | ({ tag: "rect"; x: number; y: number; width: number; height: number; rx: number } & Paint);

// FULL-COLOUR platform marks (John, 2026-10-01: "Full-colour platform marks" — readers had them
// from Rockstar's site layer and keep them): each is the platform's own colour as a ground, with
// the glyph in white on it, simplified for 22px. Platform colours: Spotify #1DB954, Apple
// Podcasts #9933CC, Audible #F8991C, YouTube #FF0000. Decorative (aria-hidden): the CTA's label
// names the platform, so the mark adds recognition, not meaning (WCAG 1.4.11 does not bind).
const WHITE = "#fff";
const GLYPH = "translate(3 3) scale(0.75)"; // a 24-unit glyph, shrunk to sit inside its ground
export const LISTEN_ICON_ELEMENTS: Record<ListenPlatform, readonly IconElement[]> = {
  spotify: [
    { tag: "circle", cx: 12, cy: 12, r: 11, fill: "#1DB954", stroke: "none" },
    { tag: "path", d: "M6.6 9.3c3.6-1.1 7.9-.8 11 1", stroke: WHITE },
    { tag: "path", d: "M7.3 12.5c3-.8 6.3-.5 8.8.9", stroke: WHITE },
    { tag: "path", d: "M8 15.5c2.3-.6 4.7-.4 6.6.7", stroke: WHITE },
  ],
  "apple-podcasts": [
    { tag: "rect", x: 1, y: 1, width: 22, height: 22, rx: 5.5, fill: "#9933CC", stroke: "none" },
    { tag: "circle", cx: 12, cy: 10, r: 2, fill: WHITE, stroke: "none", transform: GLYPH },
    { tag: "path", d: "M6.86 16.13A8 8 0 1 1 17.14 16.13", stroke: WHITE, transform: GLYPH },
    { tag: "path", d: "M9.11 13.45A4.5 4.5 0 1 1 14.89 13.45", stroke: WHITE, transform: GLYPH },
    { tag: "path", d: "M12 14.5V21", stroke: WHITE, transform: GLYPH },
  ],
  audible: [
    { tag: "rect", x: 1, y: 1, width: 22, height: 22, rx: 5.5, fill: "#F8991C", stroke: "none" },
    { tag: "path", d: "M2 10.5 12 16.5l10-6", stroke: WHITE, transform: GLYPH },
    { tag: "path", d: "M9.42 11.31a4.5 4.5 0 0 1 5.16 0", stroke: WHITE, transform: GLYPH },
    { tag: "path", d: "M7.12 8.04a8.5 8.5 0 0 1 9.76 0", stroke: WHITE, transform: GLYPH },
  ],
  youtube: [
    { tag: "rect", x: 1, y: 4.5, width: 22, height: 15, rx: 4.5, fill: "#FF0000", stroke: "none" },
    { tag: "path", d: "M10 9.2v5.6l4.8-2.8z", fill: WHITE, stroke: "none" },
  ],
};

// The root <svg>'s fixed attributes, shared verbatim by the string and the React renderings.
export const LISTEN_ICON_VIEWBOX = "0 0 24 24";
export const LISTEN_ICON_STROKE_WIDTH = "1.75";
/** The class every listen icon carries (blog-post.scss sizes it). */
export const LISTEN_ICON_CLASS = "tlr-cta-icon";

// Element → string. Attribute order mirrors the object's key order, which is also the order
// React emits them in — the parity test (listen-platforms.test.ts) holds the two to one string.
function elementString(el: IconElement): string {
  const attrs = Object.entries(el)
    .filter(([k]) => k !== "tag")
    .map(([k, v]) => ` ${k}="${String(v)}"`)
    .join("");
  return `<${el.tag}${attrs}></${el.tag}>`;
}

/**
 * The platform's icon as an HTML string — the PUBLIC render's half (renderCta). Decorative:
 * `aria-hidden` and not focusable, because the CTA's label already names the platform; a
 * second name would make a screen reader say "Spotify, Listen on Spotify".
 */
export function platformIconSvg(platform: ListenPlatform): string {
  const children = LISTEN_ICON_ELEMENTS[platform].map(elementString).join("");
  return (
    `<svg class="${LISTEN_ICON_CLASS}" viewBox="${LISTEN_ICON_VIEWBOX}" aria-hidden="true" ` +
    `focusable="false" fill="none" stroke="currentColor" stroke-width="${LISTEN_ICON_STROKE_WIDTH}" ` +
    `stroke-linecap="round" stroke-linejoin="round">${children}</svg>`
  );
}
