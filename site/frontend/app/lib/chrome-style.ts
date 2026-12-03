// The per-request site chrome rules root.tsx prints after the brand palette in its one inline
// <style>: the wordmark's case and tracking (BACKLOG-0101), the footer photograph
// (BACKLOG-0511) and the image hero's scrim (BACKLOG-0546). One entry point so root.tsx, at its BACKLOG-0233 length ceiling, names one
// function. Each part returns "" when its setting is unset, so a site that set neither prints
// exactly what it printed before (PP-8).

import type { BrandTheme } from "./contrast";
import { footerImageStyle } from "./footer-image";
import {
  dropCapStyle,
  headingAlignStyle,
  heroColumnTitleStyle,
  heroScrimStyle,
  quoteScrimStyle,
} from "./hero-scrim";
import { wordmarkStyle } from "./wordmark-style";

export interface ChromeSettings {
  wordmark_case?: string | null;
  wordmark_tracking_em?: number | null;
  footer_image_media_id?: string | null;
  hero_scrim_shape?: string | null;
  hero_scrim_strength?: number | null;
  hero_column_title?: boolean | null;
  drop_cap?: boolean | null;
  heading_align?: string | null;
  link_color?: string | null;
}

/** BACKLOG-0577 — content links in the brand colour, when the site chose it. Unset prints nothing
 *  and links stay the stylesheet's accessible blue. `linkColor` is the theme's (contrast.ts): the
 *  brand primary where it reads as text on the ground, else that same blue. `html:root` outranks
 *  the stylesheet's `:root` whichever loads last. */
export function linkColorStyle(setting: string | null | undefined, linkColor: string): string {
  return setting === "brand" ? `html:root{--tlr-color-link:${linkColor}}` : "";
}

export function chromeStyle(
  s: ChromeSettings | null | undefined,
  quoteOverlay: string,
  hero?: Pick<BrandTheme, "heroOverlay" | "heroText" | "linkColor">,
): string {
  return (
    wordmarkStyle(s?.wordmark_case, s?.wordmark_tracking_em) +
    footerImageStyle(s?.footer_image_media_id, quoteOverlay) +
    (hero
      ? heroScrimStyle(
          s?.hero_scrim_shape,
          s?.hero_scrim_strength,
          hero.heroOverlay,
          hero.heroText,
        ) +
        quoteScrimStyle(s?.hero_scrim_shape, quoteOverlay) +
        linkColorStyle(s?.link_color, hero.linkColor)
      : "") +
    heroColumnTitleStyle(s?.hero_column_title) +
    dropCapStyle(s?.drop_cap) +
    headingAlignStyle(s?.heading_align)
  );
}
