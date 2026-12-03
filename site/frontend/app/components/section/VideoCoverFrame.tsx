import { Pointer } from "../primitives";
import { responsiveSrc } from "../../lib/media-url";
import { YOUTUBE_ID_RE } from "../../lib/youtube";

// VideoCoverFrame — a film's frame as it publishes, for the Workbench (BACKLOG-0432/0435): the
// author's cover, else YouTube's poster (16:9), else the black stage with the title (9:16, John's
// ruling 3), with the player's play chip over it. A static picture: no button, no iframe, nothing
// third-party beyond the poster the published page shows too. One drawing for the gallery's tiles,
// the Film panel and the single Video block, so the three can never show a film three ways.
//
// `size` scales the chrome to the frame: a tile is 120px or 160px tall, so the player's 64px chip
// would cover a third of it; the panel's preview is the same height cap (ItemPanel).
export function VideoCoverFrame({
  youtubeId,
  cover,
  aspect,
  title,
  size,
}: {
  youtubeId: string | null | undefined;
  cover: string;
  aspect: "16:9" | "9:16";
  title: string;
  size: "tile" | "panel";
}) {
  const id = (youtubeId ?? "").trim();
  if (!YOUTUBE_ID_RE.test(id)) {
    return (
      <span className="tlr-video-cover-frame" data-aspect={aspect} data-size={size} data-empty="">
        <span className="tlr-video-cover-empty">No link yet</span>
      </span>
    );
  }
  return (
    <span className="tlr-video-cover-frame" data-aspect={aspect} data-size={size}>
      {cover ? (
        <img className="tlr-video-poster" src={responsiveSrc(cover, aspect === "9:16" ? 300 : 600)} alt="" />
      ) : aspect === "16:9" ? (
        <img className="tlr-video-poster" src={`https://i.ytimg.com/vi/${id}/hqdefault.jpg`} alt="" />
      ) : title && size === "panel" ? (
        <span className="tlr-video-cover-stage-title">{title}</span>
      ) : null}
      <span className="tlr-video-play-glyph" aria-hidden="true">
        <Pointer direction="right" />
      </span>
    </span>
  );
}
