// Video block model (BLOCKS-12). A single YouTube video, click-to-load facade. Types
// re-export from the generated contract (DOD-2); the factory mints the empty block the
// +Panel inserts.
//
// `youtube_id` is REQUIRED and shape-bounded at the backend edge (^[A-Za-z0-9_-]{11}$).
// A just-added video is born empty and kept in client state, but PRUNED from the save
// payload until it carries a valid id (PQ-21 — see dropIncompleteOuterBlocks), so autosave
// never 422s on WIP.

import type { components } from "../api/types.gen";
import { YOUTUBE_ID_RE } from "../youtube";

export type VideoBlock = components["schemas"]["VideoBlock"];

// The text bounds, mirrored from `schemas/video_block.py` (MAX_VIDEO_TITLE_LEN / _CAPTION_LEN) —
// the generated types carry no lengths, so the mirror is pinned by `test_video_gallery.py`, which
// reads this file. The single player, each gallery film and the gallery's title share them.
export const MAX_VIDEO_TITLE_LEN = 160;
export const MAX_VIDEO_CAPTION_LEN = 300;
// BACKLOG-0396: the film's description, for its VideoObject; not shown on the page.
export const MAX_VIDEO_DESCRIPTION_LEN = 1000;
// BACKLOG-0498: the single Video block's timeline (`schemas/video_moments.py`), pinned the same way
// by `test_video_timeline_0498.py`. Twelve hours in seconds; eight key moments; a moment's name.
export const MAX_VIDEO_SECONDS = 43200;
export const MAX_VIDEO_MOMENTS = 8;
export const MAX_MOMENT_LABEL_LEN = 80;

/** Python's `len()`: code points, not UTF-16 units, so the belt counts what the edge counts. */
export const charCount = (s: string | null | undefined): number => [...(s ?? "")].length;

/** 0393 cold review V-1 — why a video's text would 422 at the edge, in the author's words, or
 *  null. The fields stop at the bounds (maxLength); this is the belt at the save boundary for a
 *  value that arrived another way, so one over-long caption never fails every save of the page. */
export function overLengthReason(v: {
  title?: string | null;
  caption?: string | null;
  description?: string | null;
}): string | null {
  if (charCount(v.title) > MAX_VIDEO_TITLE_LEN) {
    return `Not saved yet — shorten the title to ${MAX_VIDEO_TITLE_LEN} characters.`;
  }
  if (charCount(v.caption) > MAX_VIDEO_CAPTION_LEN) {
    return `Not saved yet — shorten the caption to ${MAX_VIDEO_CAPTION_LEN} characters.`;
  }
  if (charCount(v.description) > MAX_VIDEO_DESCRIPTION_LEN) {
    return `Not saved yet — shorten the description to ${MAX_VIDEO_DESCRIPTION_LEN} characters.`;
  }
  return null;
}

// ── BACKLOG-0396: the description and the upload date ──────────────────────────────────────
//
// John, 2026-10-16: "both required and filled in - use description + current date". The edge
// takes them absent (every page stored before 1.1.1 has neither); the editor is where they are
// required — of a film it MAKES or CHANGES. A new film is born with today's date, and the first edit
// of a film stored before 1.1.1 dates it too (`withEditDate`), so after that it needs a description
// before it saves. A stored film nobody has touched carries neither field and saves exactly as it
// was (2026-10-17, John on jh.com's six films: one described film must not wait on five old ones);
// it states no VideoObject until it is described, and since BACKLOG-0447 AC-2 its tile says so in
// red ("No description: not in search").

type AnswerEngineFields = { description?: string | null; upload_date?: string | null };
const has = (s: string | null | undefined) => (s ?? "").trim().length > 0;

export const NEEDS_LINK = "Not saved yet — add a YouTube link.";
export const NEEDS_DESCRIPTION = "Not saved yet — add a description.";
export const NEEDS_UPLOAD_DATE = "Not saved yet — add an upload date.";

/** Today, as the upload-date field writes it: the author's own calendar day, YYYY-MM-DD. */
export function todayIso(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** A real calendar day written YYYY-MM-DD: the only upload date the edge takes. */
export function isUploadDate(v: string | null | undefined): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((v ?? "").trim());
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** Why a linked video still waits on its answer-engine fields, or null once it has both. */
export function answerEngineReason(v: AnswerEngineFields): string | null {
  if (!has(v.description)) return NEEDS_DESCRIPTION;
  return isUploadDate(v.upload_date) ? null : NEEDS_UPLOAD_DATE;
}

/**
 * A video as it was stored and has not been touched in the editor since: linked, within bounds,
 * and NO upload date at all (the key absent, not blank). Every video stored before 1.1.1 is one,
 * described or not; the editor never makes one: a new film is born dated, the first edit of an old
 * one dates it (`withEditDate`), and a cleared date field holds "" (so an author who empties the
 * date is asked for one, never mistaken for an untouched film). Keyed on the date alone, so a stored
 * film with a description and no date (an API write) saves as it was too, rather than being pruned.
 */
export function isUntouchedBefore111(
  v: { youtube_id?: string | null; title?: string | null; caption?: string | null } & AnswerEngineFields,
): boolean {
  return YOUTUBE_ID_RE.test((v.youtube_id ?? "").trim()) && overLengthReason(v) === null && v.upload_date == null;
}

/** The one rule for a single video and for each gallery film: why it is held out of the PUT, or
 *  null when it persists. In order: the link, the text bounds, then the two 0396 fields — which an
 *  untouched pre-1.1.1 video is excused (it saves as it was stored). */
export function videoHeldBackReason(
  v: { youtube_id?: string | null; title?: string | null; caption?: string | null } & AnswerEngineFields,
): string | null {
  if (!YOUTUBE_ID_RE.test((v.youtube_id ?? "").trim())) return NEEDS_LINK;
  if (isUntouchedBefore111(v)) return null;
  return overLengthReason(v) ?? answerEngineReason(v);
}

/** An edit to a film or video: the patch, plus today's date when the video has none yet. Opening a
 *  panel is not an edit; this runs only on a real change (a field, the cover). */
export function withEditDate<P extends object>(current: object, patch: P): P & AnswerEngineFields {
  const dated = (current as AnswerEngineFields).upload_date != null || "upload_date" in patch;
  return (dated ? patch : { ...patch, upload_date: todayIso() }) as P & AnswerEngineFields;
}

// ── BACKLOG-0447 AC-1: the title names the film; `show_title` prints it ──────────────────────
//
// THE DEFAULT RULE. An ABSENT key means what it meant before 1.1.3: the title prints whenever it
// is set (under a gallery film, above the single video). So every stored film renders exactly as
// it did, and rockstarblends.com's live films, which now carry titles printed under them, keep
// them. Only `false` hides the title, and the title still names the film: its VideoObject name,
// "Play video: <title>" and its cover's alt. A film MADE in the editor is born with
// `show_title: false`: the house film has a cover that carries its own words (the RSB reels quote
// the speaker in the artwork), and a 9:16 film with no cover already sets its title on the black
// stage, so printing it under the frame would say it twice. The author turns it on in the panel.

/** Whether the page prints this film's title (when it has one). */
export function showsTitle(v: { title?: string | null; show_title?: boolean | null }): boolean {
  return v.show_title !== false && (v.title ?? "").trim().length > 0;
}

export function emptyVideoBlock(): VideoBlock {
  return {
    type: "video",
    youtube_id: "",
    title: null,
    caption: null,
    upload_date: todayIso(), // 0396: today, editable; the description is the author's to write
    show_title: false, // 0447: the title names the film; printing it is the author's call
  };
}

export function isVideoBlock(block: { type: string }): block is VideoBlock {
  return block.type === "video";
}

/** A video is COMPLETE (persistable) once it carries a valid 11-char id within the text bounds
 *  and, since BACKLOG-0396, a description and an upload date (PQ-21 prune boundary). */
export function isVideoComplete(block: VideoBlock): boolean {
  return videoHeldBackReason(block) === null;
}
