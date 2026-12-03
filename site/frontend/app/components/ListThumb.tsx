import { Badge } from "./primitives";
import "./list-thumb.scss";

// ListThumb — the leading thumbnail of a Content list row (ADR-0105; John, 2026-09-29:
// "include thumbnails where applicable"). Decorative: the row's title already names the thing,
// so the image is alt="" and the frame is hidden from assistive tech — a screen reader hears
// the row once, not the row and then its picture.
//
//   mediaId  — a media-library UUID (a page cover, a gallery's first image); `?w=300` is the
//              rendition every workbench thumb already asks for, so the browser cache is shared.
//   fileType — no picture exists (a document): its type, in the Badge voice. No preview
//              pipeline is invented for it.
//   neither  — the empty frame: honest "no picture", and the titles below still line up.

interface ListThumbProps {
  mediaId?: string | null;
  focalX?: number | null;
  focalY?: number | null;
  fileType?: string;
}

export function ListThumb({ mediaId, focalX, focalY, fileType }: ListThumbProps) {
  return (
    <span className="tlr-list-thumb" aria-hidden="true">
      {mediaId ? (
        <img
          src={`/api/media/${mediaId}?w=300`}
          alt=""
          loading="lazy"
          style={
            focalX != null || focalY != null
              ? { objectPosition: `${(focalX ?? 0.5) * 100}% ${(focalY ?? 0.5) * 100}%` }
              : undefined
          }
        />
      ) : fileType ? (
        <Badge status="neutral">{fileType}</Badge>
      ) : null}
    </span>
  );
}
