// BACKLOG-0372 — the floated image's caption, edited where it shows (PQ-23: the editor previews the
// published composition). At rest it is the page's own <figcaption>, in the one caption voice;
// with the float selected it becomes the field, at the same place and width. Nothing renders for
// an empty caption at rest (PQ-5). Its own file: SectionEditor.tsx is past its 0233 ceiling.
import { MAX_FIGURE_CAPTION_LEN } from "../../lib/section/section-figure";

export function FloatCaption({
  caption,
  editing,
  onChange,
}: {
  caption: string;
  editing: boolean;
  onChange: (caption: string) => void;
}) {
  if (!editing) {
    return caption ? (
      <figcaption className="tlr-section-figure-caption">{caption}</figcaption>
    ) : null;
  }
  return (
    <input
      type="text"
      className="tlr-section-figure-caption tlr-sec-figure-caption-input"
      aria-label="Image caption"
      placeholder="Add a caption"
      maxLength={MAX_FIGURE_CAPTION_LEN}
      value={caption}
      onChange={(e) => onChange(e.target.value)}
      // Belt and braces: the figure's key handler already ignores events from its children, so
      // this only keeps any future outer listener from seeing the field's keys (cold review N4).
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    />
  );
}
