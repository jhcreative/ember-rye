import { DeleteButton, Pointer, useImagePicker } from "../primitives";

// THE CTA CONTEXT FRAME's image control (ADR-0085) — shared by two blocks.
//
// The signup block and the CTA Stay do the same job: a title, a description, and an
// optional small image floated left or right, before the click. Both preview as their
// PUBLISHED composition (PQ-23) and edit title/description in place, in each block's own
// editor — an earlier version of this file also exported a generic `CtaFrameFields`
// (plain labelled TextInputs for title + description + this image control) for the CTA
// Stay to use instead of previewing in place; PanelBlockEditor moved to the same in-place
// preview SignupBlockEditor already used, so nothing called it and it was removed
// (2026-08-13) rather than kept as an unused second path. What is genuinely shared
// between the two blocks is the SHAPE and the image, not a generic form for authoring it.
//
// THE SIDE TOGGLE IS THE SAME SIGNIFIER AS SECTION'S, NOT THE SAME CONTROL (John,
// 2026-08-13 — an earlier version of this row reused `FloatControls` verbatim, its dark
// pill and text "Remove" button). Same `Pointer` rotation (ADR-0019), so an author who has
// floated an image in prose still recognises the arrow, composed here into this frame's
// own row: a plain blue arrow, "Replace" centred beside it, and the canon `DeleteButton`
// (PQ-24 — red on hover, never a bare icon or a text "Remove") justified to the end.
//
// AND IT OFFERS NO SIZE. The frame's schema carries no width or height at all. The renderer
// caps the image against the frame's own copy so the button can never be pushed off screen
// by a tall picture (John, 2026-08-12) — there is no width control to omit here because
// there was never one to build.

export interface CtaFrameImageValue {
  media_id: string;
  alt: string;
  // REQUIRED here, unlike the renderer's defensive optional: the schema always stores a side
  // (it declares a default), so an editor value without one could only come from this file
  // forgetting to set it. Typing it optional would move that mistake from compile time into a
  // class that paints nothing — the BACKLOG-0081 shape.
  placement: "float-left" | "float-right";
}

/** The image half alone: pick, flip the side, remove. */
export function CtaFrameImageControl({
  image,
  onChange,
}: {
  image: CtaFrameImageValue | null;
  onChange: (image: CtaFrameImageValue | null) => void;
}) {
  const pickImage = useImagePicker();

  async function chooseImage() {
    // `metadata: "alt"` because alt is the ONE thing the schema requires of a frame image
    // (ADR-0021's "no alt, no insert"), and the frame has no caption or title of its own —
    // asking for fields the block cannot store would be a form that lies about what it saves.
    const r = await pickImage({
      metadata: "alt",
      title: "Image",
      initial: { media_id: image?.media_id ?? undefined, alt: image?.alt ?? undefined },
    });
    if (!r) return;
    onChange({
      media_id: r.media_id,
      alt: r.alt ?? "",
      // Keep the side the author already chose; a re-pick changes the picture, not the layout.
      placement: image?.placement ?? "float-left",
    });
  }

  // ONE column, not loose siblings (John, 2026-08-13) — a caller that lays this control
  // out beside something else (the CTA Stay's title/description column, in a row) needs
  // the picture and its controls to move as a single unit. `.tlr-cta-frame-image-column`
  // is that unit; a caller stacking things in a column instead (the signup block) gets
  // the identical markup and it costs nothing there — one more wrapping div around
  // content that was already stacking.
  const isLeft = image?.placement !== "float-right";
  const otherLabel = isLeft ? "Move image to the right" : "Move image to the left";

  return (
    <div className="tlr-cta-frame-image-column">
      {image ? (
        <>
          {/* The picture itself, enlarged (John, 2026-08-13) — an author choosing a side
              or replacing a picture should actually be able to see it, not a stamp next
              to the controls for it. Same `/api/media/{id}` src pattern ImageBlockEditor
              already uses for its own thumbnail. `?w=300` (GUARD-01): the column is a
              fixed 240px, so a rendition beats shipping the upload's original bytes into
              a thumbnail-sized box. */}
          <img
            className="tlr-cta-frame-image-thumb"
            src={`/api/media/${image.media_id}?w=300`}
            alt=""
          />
          <div className="tlr-cta-image-controls">
            <button
              type="button"
              className="tlr-cta-image-side-toggle"
              aria-label={otherLabel}
              data-side={isLeft ? "left" : "right"}
              onClick={() =>
                onChange({ ...image, placement: isLeft ? "float-right" : "float-left" })
              }
            >
              <Pointer direction={isLeft ? "right" : "left"} />
            </button>
            <button
              type="button"
              className="tlr-cta-image-replace"
              onClick={() => void chooseImage()}
            >
              Replace
            </button>
            <DeleteButton label="Remove image" onClick={() => onChange(null)} />
          </div>
        </>
      ) : (
        <button type="button" className="tlr-image-block-replace" onClick={() => void chooseImage()}>
          Add an image
        </button>
      )}
    </div>
  );
}
