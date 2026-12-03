// Video gallery block model (BACKLOG-0393). Types re-export from the generated contract (DOD-2);
// the factories mint what the add panel and "+ Film" insert; the prune is the PQ-21 save boundary.
//
// A film is LINKED once it carries a valid 11-char id; it PERSISTS once its title and caption are
// also within the edge's bounds (V-1) and, since BACKLOG-0396, it has a description and an upload
// date (title, caption and cover stay optional).
// Incomplete films stay in the editor, flagged, but never reach the PUT; a gallery with no
// complete film is held back whole. So autosave never 422s on a film whose link is still being
// pasted, and the backend (min 1, max 12, the id pattern) stays the authority.

import type { components } from "../api/types.gen";
import { YOUTUBE_ID_RE, parseYoutubeId } from "../youtube";
import { videoObjectGaps } from "../video-jsonld";
import {
  MAX_VIDEO_TITLE_LEN,
  NEEDS_DESCRIPTION,
  NEEDS_LINK,
  NEEDS_UPLOAD_DATE,
  charCount,
  overLengthReason,
  todayIso,
  videoHeldBackReason,
} from "./video";

export type VideoGalleryBlock = components["schemas"]["VideoGalleryBlock"];
export type VideoGalleryFilm = components["schemas"]["VideoGalleryItem"];
export type VideoAspect = NonNullable<VideoGalleryBlock["aspect"]>;

/** Mirrors `schemas/video_block.py` — the editor stops at the cap before the save (AC-7). */
export const MAX_FILMS_PER_GALLERY = 12;
export const MAX_VIDEO_GALLERIES_PER_PAGE = 4;

export function emptyFilm(): VideoGalleryFilm {
  // 0396: born with today's date (editable), so the description is the one field left to write.
  // 0447: born with the caption off (video.ts, the default rule); the title still names it.
  return { youtube_id: "", title: null, caption: null, cover_media_id: null, upload_date: todayIso(), show_title: false };
}

/** A new gallery is born with one empty film, so the author lands on a link field, not a void. */
export function emptyVideoGalleryBlock(): VideoGalleryBlock {
  return { type: "video_gallery", aspect: "16:9", title: null, cover_media_id: null, items: [emptyFilm()] };
}

export function isFilmComplete(film: { youtube_id?: string | null }): boolean {
  return YOUTUBE_ID_RE.test((film.youtube_id ?? "").trim());
}

/** Why this film is held out of the PUT, or null when it persists — said in its panel. One rule
 *  with the single video (`videoHeldBackReason`). */
export function filmHeldBackReason(film: VideoGalleryFilm): string | null {
  return videoHeldBackReason(film);
}

/** The flag a film's tile carries (BACKLOG-0432), like the image grid's "Alt needed": the one
 *  thing to do, in a few words. A hold comes first ("Description needed": the film is not saved).
 *  Then BACKLOG-0447 AC-2 (John 2026-10-21: "we should show 'red' if video is not going to show up
 *  in search with current config"): a film that saves but states no VideoObject says which field
 *  search needs, by the predicate the JSON-LD itself uses (`videoObjectGaps`), so the flag and the
 *  page's structured data cannot disagree. Both are red, in words (PQ-31); an untouched stored film
 *  without a description used to be flagged in a quiet "advisory" tone (v1.1.1 review L-2), and is
 *  red now for the same reason as an untitled one: search will not list it. Null when it is listed. */
export function filmFlag(film: VideoGalleryFilm): string | null {
  const reason = filmHeldBackReason(film);
  if (reason === NEEDS_LINK) return "Link needed";
  if (reason === NEEDS_DESCRIPTION) return "Description needed";
  if (reason === NEEDS_UPLOAD_DATE) return "Date needed";
  if (reason !== null) return "Too long";
  const [gap] = videoObjectGaps(film);
  return gap ? `No ${gap}: not in search` : null;
}

/** The films that persist, in order. */
export function completeFilms(block: { items?: VideoGalleryFilm[] | null }): VideoGalleryFilm[] {
  return (Array.isArray(block.items) ? block.items : []).filter((f) => filmHeldBackReason(f) === null);
}

/** Why the whole gallery is held back, or null when it saves (with its persisting films). */
export function galleryHeldBackReason(block: VideoGalleryBlock): string | null {
  if (charCount(block.title) > MAX_VIDEO_TITLE_LEN) {
    return `Not saved yet — shorten the title to ${MAX_VIDEO_TITLE_LEN} characters.`; // the block's own: the gallery's
  }
  if (completeFilms(block).length > 0) return null;
  const reasons = (Array.isArray(block.items) ? block.items : []).filter(isFilmComplete).map(filmHeldBackReason);
  if (reasons.length === 0) return NEEDS_LINK;
  if (reasons.includes(NEEDS_DESCRIPTION)) return "Not saved yet — give each film a description.";
  if (reasons.includes(NEEDS_UPLOAD_DATE)) return "Not saved yet — give each film an upload date.";
  return "Not saved yet — shorten a film's title or caption.";
}

/** The block as the PUT carries it: incomplete films pruned (PQ-21). Never called on a gallery
 *  with no complete film — that one is held back whole (`heldBackReason`). */
export function pruneVideoGallery<T extends { type: string }>(block: T): T {
  const g = block as unknown as VideoGalleryBlock; // T is the stack's block type, generic by design
  return { ...block, items: completeFilms(g) } as T;
}

/** L-8 — the link field's draft once its film's stored id has changed under it (an Undo). A draft
 *  that parses to the id is the author's own typing, kept as typed; any other gives way to the id. */
export function linkDraftFor(draft: string, id: string): string {
  return (parseYoutubeId(draft) ?? "") === id ? draft : id;
}

/** How many video galleries a stack already holds (the page cap, counted where the picker sits). */
export function countVideoGalleries(blocks: readonly { type: string }[]): number {
  return blocks.filter((b) => b?.type === "video_gallery").length;
}

/** v1.1.1 review L-3 — the editor's client keys for `ids`, given the keys it had for `prevIds`: a
 *  film whose id was there keeps its key (so an Undo that reorders keeps the open panel on its
 *  film), and any other gets a fresh one from `mint`. Duplicate ids are matched in order. */
export function rekeyByIds(prevIds: string[], prevKeys: number[], ids: string[], mint: () => number): number[] {
  const pool = new Map<string, number[]>();
  prevIds.forEach((id, i) => pool.set(id, [...(pool.get(id) ?? []), prevKeys[i]]));
  return ids.map((id) => pool.get(id)?.shift() ?? mint());
}
