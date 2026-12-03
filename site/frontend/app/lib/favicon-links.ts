// Which icon a document's tab shows (ICON-01 + ADR-0010 Implementation 6).
//
// TWO OWNERS, NEVER MIXED.
//   • A public page is the CLIENT's: their uploaded set (an SVG favicon, a multi-res .ico,
//     apple-touch) or, with none, a dot in their brand primary. A client's site never shows
//     Tailor's icon as its own.
//   • The Workbench is Tailor's: its tab shows the Tailor mark, so an author with the editor and
//     the live site open side by side can tell the two tabs apart (ADR-0010 open item 3, John
//     2026-10-06: "approve").
//
// Pure, so the rule is tested without rendering the document (favicon-links.test.ts).

export interface FaviconLink {
  rel: "icon" | "apple-touch-icon";
  type?: string;
  sizes?: string;
  href: string;
}

export interface SiteIcons {
  favicon_svg?: string | null;
  favicon_ico?: string | null;
  apple_touch_png?: string | null;
}

/** Tailor's own set (public/_tailor/, written by tools/brand/make-tailor-icons.py).
 *
 * The .ico ALONE, deliberately no SVG link: a browser prefers an SVG favicon and would draw the
 * vector at 16 px, where ADR-0010 §4 found its gaps close into a bar. The .ico carries the
 * pixel-drawn glyph at 16 and the vector at 32/48, and the browser picks the frame for the DPR.
 *
 * `/_tailor/`, not `/tailor/`: `_` is outside the slug alphabet (SLUG_REGEX), so no page can
 * ever take this address. `public/tailor/` looped a real page slugged `tailor` (BACKLOG-0383
 * regression; public-namespace.test.ts). */
export const TAILOR_ICON_LINKS: readonly FaviconLink[] = [
  { rel: "icon", sizes: "16x16 32x32 48x48", href: "/_tailor/tailor-favicon.ico" },
  { rel: "apple-touch-icon", href: "/_tailor/tailor-apple-touch-180.png" },
];

/** The client's brand-primary dot: the public fallback when no icon set was uploaded. */
export function brandDot(brandPrimary: string): string {
  return `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='8' fill='${encodeURIComponent(
    brandPrimary,
  )}'/%3E%3C/svg%3E`;
}

export function faviconLinks({
  workbench,
  icons,
  brandPrimary,
}: {
  workbench: boolean;
  icons: SiteIcons | null | undefined;
  brandPrimary: string;
}): readonly FaviconLink[] {
  if (workbench) return TAILOR_ICON_LINKS;
  const svg = icons?.favicon_svg ?? null;
  const ico = icons?.favicon_ico ?? null;
  const apple = icons?.apple_touch_png ?? null;
  // SVG first (modern browsers pick it, crisp at any DPR), then the universal multi-res .ico,
  // then apple-touch for iOS. None set → the brand dot.
  const links: FaviconLink[] = [];
  if (svg) links.push({ rel: "icon", type: "image/svg+xml", href: svg });
  if (ico) links.push({ rel: "icon", sizes: "any", href: ico });
  if (apple) links.push({ rel: "apple-touch-icon", href: apple });
  if (!svg && !ico) links.push({ rel: "icon", type: "image/svg+xml", href: brandDot(brandPrimary) });
  return links;
}
