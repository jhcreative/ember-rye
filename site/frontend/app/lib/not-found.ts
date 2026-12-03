// BACKLOG-0559 (NF1, Jony's sign-off walk, 2026-12-02): the site's 404 page is the site's own, not
// one line on bare paper. A picture (Site > Brand > 404 picture, or a brand band without one), a
// sentence, and two ways on: the site's primary action and Home.
//
// THE PRIMARY ACTION is the header's LAST item. That is where a site puts the thing it most wants a
// visitor to do ("Book a Night", "Shop", "Contact"), and it is already a published page the visitor
// can reach, so the 404 never invents a destination (PQ-5). A site with no header items offers Home
// alone. Pure, so it unit-tests without a DOM.

import { footerImageId } from "./footer-image";
import type { MenuNode } from "./menu";

export interface NotFoundView {
  /** The picture's media id, checked to be a uuid before anything builds a URL from it. */
  imageId: string | null;
  /** The primary action, or null when the header has none. */
  primary: { label: string; href: string } | null;
}

export function notFoundView(
  menu: readonly MenuNode[] | null | undefined,
  mediaId: string | null | undefined,
): NotFoundView {
  const last = menu && menu.length > 0 ? menu[menu.length - 1] : null;
  return {
    imageId: footerImageId(mediaId),
    primary:
      last && last.title.trim()
        ? { label: last.title, href: `/${last.slug}` }
        : null,
  };
}
