// The save boundary's hold-back rule (BACKLOG-0098, PQ-21) — split out of section-model.ts on
// its seam (BACKLOG-0340) when the content table and callout joined it. Re-exported from
// section-model, so every existing import keeps working.

import { isSignupComplete, type SignupBlock } from "./signup";
import { areNotesComplete, isTableNamed, type TableBlock } from "./table-block";
import { isCalloutComplete, type CalloutBlock } from "./callout-block";
import {
  filmHeldBackReason,
  galleryHeldBackReason,
  isFilmComplete,
  pruneVideoGallery,
  type VideoGalleryBlock,
  type VideoGalleryFilm,
} from "./video-gallery";
import { NEEDS_DESCRIPTION, NEEDS_UPLOAD_DATE, videoHeldBackReason, type VideoBlock } from "./video";
import { pruneVideoTimeline } from "./video-timeline";
import { codeSampleHeldBackReason, type CodeSampleBlock } from "./code-sample";
import { smallprintHeldBackReason, type SmallprintBlock } from "./smallprint";
import { factsHeldBackReason, type FactsBlock } from "./facts-block";
import { codeBlockHeldBackReason, type CodeBlock } from "./code-block";

// ── Drop not-yet-persistable OUTER blocks at the SAVE boundary ─────────────────
//
// A freshly-added Image or Media block starts EMPTY (no source picked yet). The schema
// requires EXACTLY ONE source — image: {media_id | gallery_name}; media: {feed_name |
// embed_url} — so an empty (or both-set) block 422s on EVERY autosave before the author
// can finish it (the reported "Save failed (422) … must set exactly one of …" on add).
// An in-progress block is not finished work, so we omit it from the save payload until
// it is coherent — exactly the posture the action already uses for incomplete feeds and
// galleries. The block stays in local editor state; it persists once it's valid.
// (An inline image also needs a non-empty alt — the schema's second image gate — so an
// image with a source but no alt yet is likewise held back rather than blocking saves.)
//
// A video gallery (BACKLOG-0393) is the one block pruned INSIDE as well: it persists with its
// complete films only, so a film whose link is still being pasted never 422s the whole page.
// A single video (BACKLOG-0498) persists with its timeline's complete, in-range values only: a key
// moment still being typed waits in the editor, flagged, and never 422s the page.
export function dropIncompleteOuterBlocks<T extends { type: string }>(blocks: T[]): T[] {
  if (!Array.isArray(blocks)) return blocks;
  return blocks
    .filter((b) => !!b && heldBackReason(b) === null)
    .map((b) =>
      b.type === "video_gallery"
        ? pruneVideoGallery(b)
        : b.type === "video"
          ? (pruneVideoTimeline(b as unknown as VideoBlock) as unknown as T)
          : b,
    );
}

// BACKLOG-0098 — WHY a block is held out of the save, in the author's words, or null when it
// saves. This is the ONE rule: the filter above and the editor's "Not saved yet" notice both
// read it. A held-back block stays on screen until a reload and then it is gone. Before this,
// nothing said so, and a placeholder title ("Join the list") made an empty signup look finished.
export function heldBackReason(b: { type: string }): string | null {
  if (b.type === "image") {
    const img = b as unknown as {
      media_id?: string | null;
      gallery_name?: string | null;
      alt?: string | null;
    };
    const hasMedia = (img.media_id ?? "").trim().length > 0;
    const hasGallery = (img.gallery_name ?? "").trim().length > 0;
    // neither (empty add) or both → incomplete
    if (hasMedia === hasGallery) return "Not saved yet — choose an image or a gallery.";
    if (hasMedia && (img.alt ?? "").trim().length === 0) {
      return "Not saved yet — describe the image (alt text)."; // inline needs alt
    }
    return null;
  }
  if (b.type === "media") {
    // A media block is a feed placement (the embed path retired — ADR-0035/BLOCKS-12).
    // It persists once it references a feed; an empty add is held out of the PUT.
    const m = b as unknown as { feed_name?: string | null };
    return (m.feed_name ?? "").trim().length > 0 ? null : "Not saved yet — choose a feed.";
  }
  if (b.type === "video") {
    // A video persists once it carries a valid 11-char YouTube id (BLOCKS-12 / PQ-21), within the
    // text bounds (V-1) and with a description and an upload date (BACKLOG-0396). A just-added,
    // unfilled video is held in editor state but dropped from the PUT so autosave never 422s.
    return videoHeldBackReason(b as unknown as Parameters<typeof videoHeldBackReason>[0]);
  }
  if (b.type === "video_gallery") {
    // A video gallery persists once ONE film carries a valid id within the text bounds (0393 /
    // PQ-21, V-1); the rest wait in the editor, flagged per film, and are pruned from the PUT by
    // dropIncompleteOuterBlocks. An over-long gallery title holds the whole gallery back.
    return galleryHeldBackReason(b as VideoGalleryBlock);
  }
  if (b.type === "blockquote") {
    // A blockquote persists once it carries non-blank quote text (BLOCKS-11 / PQ-21).
    // A just-added, unfilled quote is held in editor state but dropped from the PUT so
    // autosave never 422s on `quote` min_length; attribution/source are optional.
    const q = b as unknown as { quote?: string | null };
    return (q.quote ?? "").trim().length > 0 ? null : "Not saved yet — add the quote.";
  }
  if (b.type === "signup") {
    // A signup persists once it carries a TITLE (ECOM-FRESH-M1b / PQ-21; renamed from
    // `heading` by ADR-0085). It is min_length 1 at the edge and a freshly-added block is
    // born empty, so without this branch every save between adding the block and typing a
    // headline 422s.
    //
    // NOW CALLS `isSignupComplete` INSTEAD OF RE-READING THE FIELD, which is what this
    // branch's own comment said should have happened in the first place ("isSignupComplete
    // was written for this guard and then never wired into it"). The duplicate cost real
    // time on the ADR-0085 rename: the helper moved to `title` and this copy silently kept
    // reading `heading`, so every signup was pruned from every save — one unit test caught
    // it, and one is not many for a defect that would delete an author's block on save.
    return isSignupComplete(b as unknown as SignupBlock) ? null : "Not saved yet — add a title.";
  }
  if (b.type === "table") {
    // A content table persists once it has a caption and every column is named (0340) — the
    // backend refuses either blank, and a just-added table is born without both.
    // BACKLOG-0374: and once every cell note has a label and a title (its button's name and
    // its dialog's), which the backend refuses blank. The caption and columns are named first.
    const table = b as unknown as TableBlock;
    if (!isTableNamed(table)) return "Not saved yet — add a caption and name every column.";
    return areNotesComplete(table) ? null : "Not saved yet — give every side panel a label and a title.";
  }
  if (b.type === "callout") {
    // A callout persists once it has a title — its aside's accessible name (0340).
    return isCalloutComplete(b as unknown as CalloutBlock) ? null : "Not saved yet — add a title.";
  }
  if (b.type === "facts") {
    // Facts persist once every row has a label and every value some text, links safe (0506).
    return factsHeldBackReason(b as unknown as FactsBlock);
  }
  if (b.type === "code_sample") {
    // A code sample persists once it carries code (0417) — the backend refuses it blank.
    return codeSampleHeldBackReason(b as unknown as CodeSampleBlock);
  }
  if (b.type === "smallprint") {
    // Small print persists once it says something (0414) — the backend refuses it blank.
    return smallprintHeldBackReason(b as unknown as SmallprintBlock);
  }
  if (b.type === "code") {
    // A Code block persists once it is more than its starter (0437): blank buffers still pass.
    return codeBlockHeldBackReason(b as unknown as CodeBlock);
  }
  return null; // sections pass through (validity handled elsewhere)
}

// BACKLOG-0340 review (PQ-21 / PQ-5) — the hold-back above is only safe for a block that was
// NEVER saved. A table the server already holds, made incomplete by retyping its caption or a
// column label, would be pruned from the next autosave — and a PUT without it DELETES it, rows,
// cites and all, while the notice said "Not saved yet". So the save path asks this first: if
// pruning would leave fewer complete blocks of some type than the last save persisted, a saved
// block is at risk, and the save is skipped (the page stays dirty) with this reason.
//
// Counted per type, because blocks carry no ids: the last save persisted exactly its COMPLETE
// blocks (`lastSaved` is the payload as sent, incomplete ones included — the server pruned
// those). Deleting a block is never "at risk": that is a complete-count drop with nothing
// incomplete left to blame, and the author meant it.
//
// BACKLOG-0396 made a description and an upload date part of a video's completeness. A video or
// film stored before 1.1.1 has neither and, untouched, still passes the rule (video.ts,
// `isUntouchedBefore111`): it saves as it was. Once the author changes one it needs both, and a
// changed one the server holds is exactly the 0340 case: pruning it would delete it, so the save
// is held — by that film alone, named in the message (2026-10-17, John on jh.com: one described
// film was held by five untouched ones). Videos and films are matched by IDENTITY, not counted
// (`savedVideoAtRisk`; v1.1.1 cold review H-1: a count let "edit old A, add new C" prune A).
export function savedBlockAtRisk(
  current: { type: string }[],
  lastSaved: { type: string }[],
): string | null {
  const tally = (blocks: { type: string }[]) => {
    const complete = new Map<string, number>();
    const incomplete = new Map<string, { type: string }>();
    for (const b of Array.isArray(blocks) ? blocks : []) {
      if (!b) continue;
      // A LINKED video that is held back is matched by its id below (H-1); an unlinked one has no
      // id left, so it is counted here like any block. A gallery has no id: counted here, and its
      // films are matched by id below.
      if (b.type === "video" && heldBackReason(b) !== null && isFilmComplete(b as never)) continue;
      if (heldBackReason(b) === null) complete.set(b.type, (complete.get(b.type) ?? 0) + 1);
      else if (!incomplete.has(b.type)) incomplete.set(b.type, b);
    }
    return { complete, incomplete };
  };
  const now = tally(current);
  const saved = tally(lastSaved).complete;
  for (const [type, block] of now.incomplete) {
    if ((now.complete.get(type) ?? 0) < (saved.get(type) ?? 0)) return riskMessage(block);
  }
  return savedVideoAtRisk(current, lastSaved);
}

const asChange = (reason: string) => reason.replace(/^Not saved yet/, "Changes not saved");

type Waiting = { film: VideoGalleryFilm; name: string };

/** A gallery's films still waiting on something (linked, but held back), each with its name in a
 *  sentence: its title in quotes, else its place ("film 3"). */
function waitingIn(blocks: { type: string }[]): Waiting[] {
  return (Array.isArray(blocks) ? blocks : [])
    .filter((b) => b?.type === "video_gallery")
    .flatMap((b) => {
      const items = (b as unknown as VideoGalleryBlock).items;
      return (Array.isArray(items) ? items : []).map((film, i) => ({
        film,
        name: (film.title ?? "").trim() ? `“${(film.title ?? "").trim()}”` : `film ${i + 1}`,
      }));
    })
    .filter(({ film }) => isFilmComplete(film) && filmHeldBackReason(film) !== null);
}

/** The held save's words, naming what holds it: one film by name, several by count. */
function waitingMessage(waiting: Waiting[]): string {
  const say = (group: Waiting[], what: string) =>
    group.length === 1
      ? `Not saved — ${group[0].name} needs ${what}.`
      : `Not saved — ${group.length} films need ${what}.`;
  const describe = waiting.filter((w) => filmHeldBackReason(w.film) === NEEDS_DESCRIPTION);
  if (describe.length > 0) return say(describe, "a description");
  const date = waiting.filter((w) => filmHeldBackReason(w.film) === NEEDS_UPLOAD_DATE);
  if (date.length > 0) return say(date, "an upload date");
  return asChange(filmHeldBackReason(waiting[0].film) ?? "");
}

/** What a held save says when THIS block holds it (BlockStack shows it on the block, too). */
export function riskMessage(b: { type: string }): string {
  const reason = heldBackReason(b) ?? "";
  if (b.type === "video") {
    if (reason === NEEDS_DESCRIPTION) return "Not saved — this video needs a description.";
    if (reason === NEEDS_UPLOAD_DATE) return "Not saved — this video needs an upload date.";
  }
  if (b.type === "video_gallery") {
    const waiting = waitingIn([b]);
    if (waiting.length > 0) return waitingMessage(waiting);
  }
  return asChange(reason);
}

// ── v1.1.1 cold review H-1 / M-1: videos and films by identity ─────────────────────────────
//
// A video's identity is its YouTube id: the one field every stored video and film has, and the one
// the author cannot change without making it a different film. A video or film is AT RISK when
// this save drops it (it is linked, but it, or its gallery, is held back) while the last save sent
// that id and this one would send it fewer times. Counting by type was not enough: editing old A
// (now held) and adding complete C kept the total and pruned A from the live page (H-1), and
// deleting A while new N was half-written dropped the total and blamed N (M-1). By id, N was never
// sent, and A is missed by name. A film whose LINK is replaced is a new film by this rule: its old
// id is no longer on the page, as it would not be after the replacement saves.
type Dropped = { id: string; name: string; reason: string; video: boolean };

/** The ids a payload sends, counted: what the server holds after it (dropIncompleteOuterBlocks). */
function sentIds(blocks: { type: string }[]): Map<string, number> {
  const ids = new Map<string, number>();
  const add = (id: string | null | undefined) => {
    const key = (id ?? "").trim();
    if (key) ids.set(key, (ids.get(key) ?? 0) + 1);
  };
  for (const b of dropIncompleteOuterBlocks(Array.isArray(blocks) ? blocks : [])) {
    if (b.type === "video") add((b as unknown as { youtube_id?: string }).youtube_id);
    if (b.type === "video_gallery") for (const f of (b as unknown as VideoGalleryBlock).items ?? []) add(f.youtube_id);
  }
  return ids;
}

/** The linked videos and films this save drops: held back themselves, or inside a held gallery. */
function droppedVideos(blocks: { type: string }[]): Dropped[] {
  const out: Dropped[] = [];
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (b?.type === "video") {
      const reason = heldBackReason(b);
      if (reason !== null && isFilmComplete(b as never)) {
        out.push({ id: (b as unknown as { youtube_id: string }).youtube_id.trim(), name: "this video", reason, video: true });
      }
    }
    if (b?.type !== "video_gallery") continue;
    const galleryReason = heldBackReason(b);
    ((b as unknown as VideoGalleryBlock).items ?? []).forEach((film, i) => {
      const reason = filmHeldBackReason(film) ?? galleryReason;
      if (reason === null || !isFilmComplete(film)) return;
      const title = (film.title ?? "").trim();
      out.push({ id: film.youtube_id.trim(), name: title ? `“${title}”` : `film ${i + 1}`, reason, video: false });
    });
  }
  return out;
}

/** A video or film the server holds that this save would drop, named; null when none is. */
function savedVideoAtRisk(current: { type: string }[], lastSaved: { type: string }[]): string | null {
  const before = sentIds(lastSaved);
  const after = sentIds(current);
  const atRisk = droppedVideos(current).filter((d) => (after.get(d.id) ?? 0) < (before.get(d.id) ?? 0));
  if (atRisk.length === 0) return null;
  const say = (group: Dropped[], what: string) =>
    group.length === 1
      ? `Not saved — ${group[0].name} needs ${what}.`
      : `Not saved — ${group.length} ${group.every((d) => d.video) ? "videos" : "films"} need ${what}.`;
  const describe = atRisk.filter((d) => d.reason === NEEDS_DESCRIPTION);
  if (describe.length > 0) return say(describe, "a description");
  const date = atRisk.filter((d) => d.reason === NEEDS_UPLOAD_DATE);
  if (date.length > 0) return say(date, "an upload date");
  return asChange(atRisk[0].reason);
}

/** BlockStack's notice: a gallery that persists may still hold the save, for its waiting films. */
export function galleryHoldsTheSave(b: { type: string }, atRisk: string): boolean {
  return b.type === "video_gallery" && atRisk.startsWith("Not saved —") && waitingIn([b]).length > 0;
}
