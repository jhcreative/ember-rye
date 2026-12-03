import { useContext, useEffect, useId, useState } from "react";
import { Checkbox, Select, TextInput, Textarea } from "../primitives";
import { YOUTUBE_ID_RE, parseYoutubeId } from "../../lib/youtube";
import {
  MAX_VIDEO_CAPTION_LEN,
  MAX_VIDEO_DESCRIPTION_LEN,
  MAX_VIDEO_TITLE_LEN,
  isUntouchedBefore111,
  isUploadDate,
  overLengthReason,
} from "../../lib/section/video";
import { linkDraftFor } from "../../lib/section/video-gallery";
import { videoObjectGaps, type VideoObjectGap } from "../../lib/video-jsonld";
import { featuredResolver } from "../../lib/featured-page";
import { FeaturedPagesContext } from "./featured-pages-context";
import { CapHint, SavedAsHint } from "./VideoFieldHints";

// VideoFields — ONE film's fields, in reading order, for a gallery's Film panel and the single
// Video block's panel alike (BACKLOG-0432/0435: one video and a gallery edit the same way):
//
//   YouTube link · Title · Show the title · Caption · Description · Upload date · Featured in
//
// Each is a full-width row of its panel (0379: the link field holds the whole pasted URL, so it
// must be wide enough to read it back). The link is a LOCAL draft: the block stores the 11-char id,
// the author edits a URL. The text fields stop at the edge's bounds and say so (V-1).
//
// THE TWO 0396 FIELDS (John, 2026-10-16: "both required and filled in - use description + current
// date"). A film the author makes or changes is held back from the save until it has both (PQ-21),
// and the fields say what is missing once the film has a link. A new film is born with today's
// date; a film stored before 1.1.1 has none and saves untouched, and its HOST dates it on the first
// real edit (`withEditDate`), never on opening the panel — opening is not a change (2026-10-17). Neither is shown on the page: they are the film's VideoObject for answer engines,
// which is the consequence the description's placeholder names (PQ-26).
//
// BACKLOG-0447. AC-1: the Title is the film's NAME (its VideoObject, its play button, its cover's
// alt); the switch under it only prints it (the default rule: lib/section/video.ts, `showsTitle`; absent reads as on).
// AC-2 (John 2026-10-21: "we should show 'red' if video is not going to show up in search with
// current config"): a linked film that would state no VideoObject is red on each field search
// needs, in words, by `videoObjectGaps`, the predicate the JSON-LD itself uses. It is a flag, not a
// hold: the film still saves; where a field also holds the save, the hold's words win. AC-5:
// Featured in is picked from the site's published pages (FeaturedPagesContext), never typed; a
// stored page that no longer resolves is red, and the public page leaves its link out.

export type VideoFieldsValue = {
  youtube_id?: string;
  title?: string | null;
  caption?: string | null;
  description?: string | null;
  upload_date?: string | null;
  show_title?: boolean | null;
  featured_in?: string | null;
};

/** AC-2's words, per field: what is missing, and what that costs. */
const notListed = (gap: VideoObjectGap) => `No ${gap}: search engines won't list this film.`;

export function VideoFields({
  value,
  onChange,
  focusLink = false,
  titlePlaceholder,
  captionPlaceholder,
  showTitleLabel,
}: {
  value: VideoFieldsValue;
  onChange: (patch: Partial<VideoFieldsValue>) => void;
  /** True for a film + Film just made: the link takes the focus once its panel is open. */
  focusLink?: boolean;
  titlePlaceholder: string;
  captionPlaceholder: string;
  /** The switch's words: where this block prints its title ("under the film", "above the video"). */
  showTitleLabel: string;
}) {
  const uid = useId();
  const [draft, setDraft] = useState(value.youtube_id ?? "");
  // 0393 cold review L-8: the draft follows an id that changes UNDER it (the save toast's Undo,
  // or a block added above in a stack keyed by place). The author's own typing never trips it:
  // what they type parses to exactly the id it commits.
  const id = value.youtube_id ?? "";
  const [seenId, setSeenId] = useState(id);
  if (id !== seenId) {
    setSeenId(id);
    setDraft(linkDraftFor(draft, id));
  }

  // After the panel's showModal (a parent's effect, which runs after this one) has placed the
  // dialog's own first focus: the next task is ours.
  useEffect(() => {
    if (!focusLink) return;
    const t = setTimeout(() => document.getElementById(`${uid}-url`)?.focus(), 0);
    return () => clearTimeout(t);
  }, [focusLink, uid]);

  const parsed = parseYoutubeId(draft);
  const urlError =
    draft.trim() !== "" && parsed === null
      ? "That doesn't look like a YouTube link. Paste a youtube.com, youtu.be or Shorts URL."
      : undefined;
  // The two 0396 fields speak once there is a film to describe: before the link, the link is the
  // one thing missing, and the tile's flag already says so.
  // An untouched stored film saves as it is: its description is asked for, but not as the price of
  // saving, and it has no date to complain about until the first edit gives it one.
  const linked = YOUTUBE_ID_RE.test(id.trim());
  const untouched = isUntouchedBefore111(value);
  // Before the link, the link is the one gap, and the tile already says so.
  const gaps = linked ? videoObjectGaps(value) : [];
  const titleError = gaps.includes("title") ? notListed("title") : undefined;
  const descriptionError =
    linked && !untouched && !(value.description ?? "").trim()
      ? "Add a description to save this film."
      : gaps.includes("description")
        ? notListed("description")
        : undefined;
  const dateError =
    linked && !untouched && !isUploadDate(value.upload_date)
      ? "Add the day it went up on YouTube to save this film."
      : gaps.includes("upload date")
        ? notListed("upload date")
        : undefined;
  const pages = useContext(FeaturedPagesContext);
  const featuredIn = (value.featured_in ?? "").trim();
  const featuredError =
    featuredIn && !featuredResolver(pages)(featuredIn)
      ? "That page isn't published: the Watch & read link won't show."
      : undefined;
  // A stored page that no longer resolves stays visible as the current choice, so the red names it.
  const featuredOptions = [
    ...pages.map((p) => ({ value: p.path, label: p.title })),
    ...(featuredError ? [{ value: featuredIn, label: `/${featuredIn} (not published)` }] : []),
  ];
  const tooLong = linked ? overLengthReason(value) : null;

  return (
    <>
      <TextInput
        id={`${uid}-url`}
        label="YouTube link"
        type="url"
        value={draft}
        onChange={(next) => {
          setDraft(next);
          onChange({ youtube_id: parseYoutubeId(next) ?? "" });
        }}
        error={urlError}
        placeholder="Paste a link"
        describedBy={parsed && draft.trim() !== parsed ? `${uid}-saves-as` : undefined}
      />
      <SavedAsHint id={`${uid}-saves-as`} draft={draft} parsed={parsed} />
      <TextInput
        id={`${uid}-title`}
        label="Title"
        value={value.title ?? ""}
        onChange={(next) => onChange({ title: next || null })}
        placeholder={titlePlaceholder}
        maxLength={MAX_VIDEO_TITLE_LEN}
        error={titleError}
      />
      <CapHint value={value.title} max={MAX_VIDEO_TITLE_LEN} noun="title" />
      <Checkbox
        id={`${uid}-show-title`}
        label={showTitleLabel}
        value={value.show_title !== false}
        onChange={(next) => onChange({ show_title: next })}
      />
      <Textarea
        id={`${uid}-caption`}
        label="Caption"
        rows={2}
        value={value.caption ?? ""}
        onChange={(next) => onChange({ caption: next || null })}
        placeholder={captionPlaceholder}
        maxLength={MAX_VIDEO_CAPTION_LEN}
      />
      <CapHint value={value.caption} max={MAX_VIDEO_CAPTION_LEN} noun="caption" />
      <Textarea
        id={`${uid}-description`}
        label="Description"
        rows={3}
        value={value.description ?? ""}
        onChange={(next) => onChange({ description: next || null })}
        placeholder="Not shown on the page: search and answer engines read it"
        maxLength={MAX_VIDEO_DESCRIPTION_LEN}
        error={descriptionError}
      />
      <CapHint value={value.description} max={MAX_VIDEO_DESCRIPTION_LEN} noun="description" />
      <TextInput
        id={`${uid}-date`}
        label="Upload date"
        type="date"
        value={value.upload_date ?? ""}
        // A cleared date is "", never null: an emptied field asks for a date, and a film is never
        // mistaken for one untouched since before 1.1.1 (video.ts, isUntouchedBefore111).
        onChange={(next) => onChange({ upload_date: next })}
        error={dateError}
      />
      <Select
        id={`${uid}-featured`}
        label="Featured in"
        placeholder="None"
        options={featuredOptions}
        value={featuredIn}
        onChange={(next) => onChange({ featured_in: next || null })}
        error={featuredError}
      />
      {/* A text bound this film's fields could only pass by arriving another way (V-1). */}
      {tooLong ? <p className="tlr-admin-hint">{tooLong}</p> : null}
    </>
  );
}
