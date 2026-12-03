import { useState } from "react";
import { ItemPanel, Pointer, useImagePicker } from "../primitives";
import { showsTitle, withEditDate, type VideoBlock } from "../../lib/section/video";
import { YOUTUBE_ID_RE } from "../../lib/youtube";
import { responsiveSrc } from "../../lib/media-url";
import { VideoCoverFrame } from "./VideoCoverFrame";
import { VideoFields } from "./VideoFields";
import { VideoTimelineFields } from "./VideoTimelineFields";
import { formatClock, publishedMoments } from "../../lib/video-timeline";
import { pruneVideoTimeline, type SectionAnchorOption } from "../../lib/section/video-timeline";

// VideoBlockEditor (BLOCKS-12; cover-first since BACKLOG-0435) — a single YouTube video behind the
// click-to-load privacy facade, edited the way a gallery film is (John, 2026-10-16: "Single Video
// block too": one video and a gallery edit the same way).
//
// THE BLOCK IS ITS PUBLISHED COMPOSITION (PQ-23): the on-site facade in its real classes — the
// title, the poster (the author's cover, else YouTube's) with the branded play Pointer, the caption
// — with one util link, **Edit video**, on the title row (PQ-28). Clicking the frame does the same.
// Nothing stacks under the preview.
//
// THE PANEL is the shared ItemPanel (BACKLOG-0434): the film as it publishes and Change / Clear
// cover pinned, then VideoFields, full width — the link, the title, the caption (0379's three
// rows: a whole pasted URL reads back), the description and the upload date (BACKLOG-0396). The
// block has no order or delete of its own in the panel: the block stack owns both.
//
// The author pastes ANY YouTube URL form; VideoFields parses it to the 11-char id, which is what we
// persist (never a URL), and the backend re-validates the shape on save. A video without a link,
// a description or an upload date is held out of the PUT (PQ-21, dropIncompleteOuterBlocks).
//
// BACKLOG-0498: the panel's timeline (Starts at, Length, Key moments, Transcript) follows the film's
// fields (VideoTimelineFields), and the preview shows the moments row the page will publish (PQ-23),
// as text: a `?t=` link here would leave the editor.
export function VideoBlockEditor({
  block,
  onChange,
  anchors = [],
}: {
  block: VideoBlock;
  onChange: (block: VideoBlock) => void;
  /** This page's anchored Sections: the Transcript's choices (BlockStack reads them off the page). */
  anchors?: readonly SectionAnchorOption[];
}) {
  const pickImage = useImagePicker();
  const [open, setOpen] = useState(false);
  const id = (block.youtube_id ?? "").trim();
  const parsedId = YOUTUBE_ID_RE.test(id) ? id : null;
  const title = (block.title ?? "").trim();
  const caption = (block.caption ?? "").trim();
  const cover = (block.cover_media_id ?? "").trim();
  // The row as the save will send it (time order, complete moments only), so the preview shows
  // what the page will publish while the author types moments in any order.
  const moments = publishedMoments(pruneVideoTimeline(block).moments);

  // The cover (BACKLOG-0367): the author's own frame in place of YouTube's 480px thumbnail.
  // No alt is asked for — the play button carries the accessible name and the poster's alt
  // stays the title, as it does without a cover. No hint when none is set (John, 2026-10-05).
  async function chooseCover() {
    const r = await pickImage({ metadata: "none", title: "Cover", initial: { media_id: cover || undefined } });
    if (r) edit({ cover_media_id: r.media_id });
  }

  const openPanel = () => setOpen(true);
  // An edit dates a video that has no date yet (stored before 1.1.1): from then on it is a changed
  // video and needs a description to save (0396, 2026-10-17). Opening the panel is not an edit.
  const edit = (patch: Partial<VideoBlock>) => onChange({ ...block, ...withEditDate(block, patch) });

  return (
    <div className="tlr-video-editor">
      {/* Live preview — the on-site facade in its real classes (PQ-23). No iframe, no YouTube
          network at rest here either: the poster is the only third-party load. */}
      <div className="tlr-video tlr-video-preview">
        <div className="tlr-video-editor-head">
          {/* The page prints the title only when the switch is on (BACKLOG-0447 AC-1, PQ-23). */}
          {showsTitle(block) ? <h2 className="tlr-video-title">{title}</h2> : null}
          <button type="button" className="tlr-image-block-replace" aria-haspopup="dialog" onClick={openPanel}>
            Edit video
          </button>
        </div>
        <div className="tlr-video-frame" data-empty={parsedId ? undefined : ""}>
          <button
            type="button"
            className="tlr-video-edit-cover"
            aria-haspopup="dialog"
            // Never the title row's own name: two controls called "Edit video" in one block read as
            // one to a screen reader, and as two to a locator (Tier 3, 2026-10-17).
            aria-label={`Edit video: ${title || (parsedId ? "untitled" : "add a YouTube link")}`}
            onClick={openPanel}
          >
            {parsedId ? (
              <>
                <img
                  className="tlr-video-poster"
                  src={cover ? responsiveSrc(cover, 900) : `https://i.ytimg.com/vi/${parsedId}/hqdefault.jpg`}
                  alt=""
                  loading="lazy"
                />
                {/* The same centred play badge the public facade uses (.tlr-video-play-glyph). */}
                <span className="tlr-video-play-glyph" aria-hidden="true">
                  <Pointer direction="right" />
                </span>
              </>
            ) : (
              <span className="tlr-video-placeholder">Paste a YouTube link to preview the video here.</span>
            )}
          </button>
        </div>
        {moments.length > 0 ? (
          <div className="tlr-video-moments" role="group" aria-label="Key moments">
            <ol className="tlr-video-moments-list">
              {moments.map((m) => (
                <li key={m.seconds}>
                  <span className="tlr-video-moment">
                    <span className="tlr-video-moment-time">{formatClock(m.seconds)}</span>{" "}
                    <span className="tlr-video-moment-label">{m.label}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        ) : null}
        {caption ? <p className="tlr-video-caption">{caption}</p> : null}
      </div>

      <ItemPanel
        open={open}
        onClose={() => setOpen(false)}
        title="Video"
        preview={<VideoCoverFrame youtubeId={block.youtube_id} cover={cover} aspect="16:9" title={title} size="panel" />}
        change={{ label: cover ? "Change cover" : "Add a cover", onClick: () => void chooseCover() }}
        clear={cover ? { label: "Clear cover", onClick: () => edit({ cover_media_id: null }) } : null}
      >
        {open ? (
          <VideoFields
            value={block}
            onChange={edit}
            titlePlaceholder="The video's name, for search and the play button"
            captionPlaceholder="Shown below the video"
            showTitleLabel="Show the title above the video"
          />
        ) : null}
        {open ? <VideoTimelineFields value={block} onChange={edit} anchors={anchors} /> : null}
      </ItemPanel>
    </div>
  );
}
