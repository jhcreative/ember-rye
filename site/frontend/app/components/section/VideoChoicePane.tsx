import { MAX_VIDEO_GALLERIES_PER_PAGE } from "../../lib/section/video-gallery";

// The add panel's "Video or Gallery" step (BACKLOG-0393) — the twin of "Image or Gallery": one root
// row, two choices behind it, so the new block is found beside Video without adding a fifteenth
// row to a list 0349 is regrouping (PQ-27). Its own file so BlockStack stays under the 0233 limit.
//
// At the page cap the gallery row stays visible and disabled, with the reason as its hint: the
// editor stops before the save rather than letting the backend's 422 say it (AC-7).
export function VideoChoicePane({
  galleriesOnPage,
  onPick,
}: {
  galleriesOnPage: number;
  onPick: (type: "video" | "video_gallery") => void;
}) {
  const full = galleriesOnPage >= MAX_VIDEO_GALLERIES_PER_PAGE;
  return (
    <ul className="tlr-add-list">
      <li>
        <button type="button" className="tlr-add-choice" onClick={() => onPick("video")}>
          <span className="tlr-add-choice-label">Single video</span>
          <span className="tlr-add-choice-hint">One film, at the reading width.</span>
        </button>
      </li>
      <li>
        <button
          type="button"
          className="tlr-add-choice"
          disabled={full}
          onClick={() => onPick("video_gallery")}
        >
          <span className="tlr-add-choice-label">Video gallery</span>
          <span className="tlr-add-choice-hint">
            {full
              ? `A page holds ${MAX_VIDEO_GALLERIES_PER_PAGE} video galleries.`
              : "A strip of films, 16:9 or 9:16 Shorts."}
          </span>
        </button>
      </li>
    </ul>
  );
}
