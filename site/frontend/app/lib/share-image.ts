// BACKLOG-0487: what a page shares, and why, in the words the Workbench shows. Pure, so the rule is
// testable without an instance (the shape of page-cover.ts). It mirrors social-meta.ts's rungs: the
// hero, then the effective cover (the chosen image, then the first image the page renders), then
// the site's share image. The order stays as it is: changing it would move what live pages share.

import { CROP_ASPECT, croppedSrc } from "./media-url";

// The width and crop social-meta.ts asks for, so the preview is the picture that ships.
const SHARE_PREVIEW_WIDTH = 900;
// The note's small picture draws at 48px, so it takes the smaller of the two served widths.
export const SHARE_NOTE_THUMB_WIDTH = 400;

export type ShareSource = "hero" | "chosen" | "first-image" | "site" | "none" | "unsaved";

export interface ShareState {
  source: ShareSource;
  /** The picture to show beside the sentence; null when the site's default is what goes out. */
  mediaId: string | null;
  note: string;
}

export function shareImageState(page: {
  heroMediaId: string | null | undefined;
  chosenMediaId: string | null | undefined;
  /** The page's effective cover as last saved (`card_media_id`). */
  cardMediaId: string | null | undefined;
  /** A hero or chosen image was removed and not saved yet, so `cardMediaId` is stale. */
  removedUnsaved?: boolean;
  /** Does the site have a share image? Without one, nothing goes out (social-meta.ts). */
  siteImage: boolean;
}): ShareState {
  const { heroMediaId, chosenMediaId, cardMediaId, removedUnsaved, siteImage } = page;
  if (heroMediaId) {
    return {
      source: "hero",
      mediaId: heroMediaId,
      note: "Shared links show the hero image, not one chosen here.",
    };
  }
  if (chosenMediaId) {
    return { source: "chosen", mediaId: chosenMediaId, note: "Shared links show this image." };
  }
  if (removedUnsaved) {
    return { source: "unsaved", mediaId: null, note: "Save to see which image shared links show." };
  }
  if (cardMediaId) {
    return {
      source: "first-image",
      mediaId: cardMediaId,
      note: "Shared links show this page's first image.",
    };
  }
  if (!siteImage) {
    return { source: "none", mediaId: null, note: "Shared links go out with no image." };
  }
  return { source: "site", mediaId: null, note: "Shared links show the site's share image." };
}

export function sharePreviewUrl(
  mediaId: string,
  focalX?: number | null,
  focalY?: number | null,
  width: typeof SHARE_NOTE_THUMB_WIDTH | typeof SHARE_PREVIEW_WIDTH = SHARE_PREVIEW_WIDTH,
): string {
  return croppedSrc(mediaId, width, focalX, focalY, CROP_ASPECT);
}
