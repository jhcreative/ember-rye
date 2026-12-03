import { useId, useState } from "react";

import {
  Button,
  FieldError,
  Segmented,
  SidePanel,
  GallerySummary,
  useImagePicker,
} from "../primitives";
import {
  type ImageBlock,
  type GalleryPreview,
  DEFAULT_IMAGE_FIT,
  IMAGE_FIT_OPTIONS,
  fitOf,
  variantOf,
} from "../../lib/section/image-block";
import {
  isUnresolvedBinding,
  unresolvedBindingMessage,
} from "../../lib/section/unresolved-binding";

// ImageBlockEditor (BLOCKS-05) — the in-place body for a placed Image block. The VARIANT is
// fixed at add-time by the +Panel picker (Single image vs a specific gallery), so there is NO
// variant toggle and NO gallery dropdown here (John, 2026-07-10): the block just presents what
// was chosen.
//
// SINGLE IMAGE — editable: the image + its metadata (alt/title/caption) are chosen/changed in
// the shared ImagePicker; the block shows the chosen image + a summary + "Change image". The
// picker owns the required-alt / alt≠caption gate (FORMS-02); the block mirrors a missing alt.
// Below the preview, one Segmented control chooses the FIT (BACKLOG-0201, John 2026-09-22):
// "Cropped (3:2)" — the uniform site-wide shape, and the default — or "Whole image", the
// picture at its own aspect capped at 60vh. Segmented, not a dropdown: two always-visible
// options is exactly what it is for, and it is what the Blockquote background and the Media
// placement already use for a per-block enum.
//
// GALLERY — a read-only PREVIEW of a gallery authored in the Images tab: the display title (as
// it renders on-site, when set), the GallerySummary primitive (caret opens a read-only preview
// of the additional images — no edits here), and a quiet "Replace gallery" link that re-picks.

interface ImageBlockEditorProps {
  block: ImageBlock;
  onChange: (block: ImageBlock) => void;
  /** The page's galleries summarised — the gallery preview + the Replace picker (BLOCKS-05). */
  galleries?: GalleryPreview[];
  /** BACKLOG-0057 — the SITE registry's names alone: what `render-page.server.ts` resolves.
   *  A strict subset of `galleries` above, which is the merged picker list. */
  resolvableGalleryNames?: string[];
}

export function ImageBlockEditor({
  block,
  onChange,
  galleries = [],
  resolvableGalleryNames = [],
}: ImageBlockEditorProps) {
  const altId = useId();
  const bodyId = useId();
  const pickImage = useImagePicker();
  // Local UI state: the gallery preview's disclosure, and the Replace picker.
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [replacing, setReplacing] = useState(false);

  // Open the shared picker for the single image + its metadata; write back ONLY the inline
  // source fields so the schema xor holds by construction (AC-5). `initial` re-seeds the picker
  // with the current image + metadata so "Change image" is an edit, not a reset.
  async function chooseInline() {
    const r = await pickImage({
      metadata: "full",
      title: "Image",
      initial: {
        media_id: block.media_id ?? undefined,
        alt: block.alt ?? undefined,
        title: block.title ?? undefined,
        caption: block.caption ?? undefined,
      },
    });
    if (!r) return;
    // The fit survives "Change image": swapping the picture is not a request to re-crop it.
    onChange({
      type: "image",
      media_id: r.media_id,
      alt: r.alt ?? "",
      title: r.title,
      caption: r.caption,
      fit: fitOf(block),
    });
  }

  function setGalleryName(gallery_name: string) {
    onChange({ type: "image", gallery_name, fit: DEFAULT_IMAGE_FIT });
    setReplacing(false);
  }

  const variant = variantOf(block);

  if (variant === "inline") {
    const alt = (block.alt ?? "").trim();
    const title = (block.title ?? "").trim();
    const caption = (block.caption ?? "").trim();
    const hasMedia = !!(block.media_id ?? "").trim();
    // The picker gates alt on confirm, so an image chosen here always has alt; this mirrors a
    // legacy / edge block that still lacks it (the publish gate is the authority).
    const altError =
      hasMedia && alt.length === 0 ? "Alt text is required — set it in the image panel." : undefined;

    return (
      <div className="tlr-image-block-editor" role="group" aria-label="Image block">
        {hasMedia ? (
          // Centered WYSIWYG-lite preview (PQ-23): the on-site title (when set), the WHOLE image
          // (≤120px tall, true aspect), then the caption — the published composition — plus a
          // util-link "Change image". Mirrors the placed gallery block (John, 2026-07-10).
          <div className="tlr-image-block-single-preview">
            {title ? <h2 className="tlr-image-title">{title}</h2> : null}
            {/* The image container shrinks to the image (any aspect) and centres in the column;
                "Replace" anchors to ITS bottom-right, not the column's (John, 2026-07-10). */}
            <span className="tlr-image-block-single-figure">
              <img
                className={
                  fitOf(block) === "cover"
                    ? "tlr-image-block-single-img tlr-image-block-single-img--cropped"
                    : "tlr-image-block-single-img"
                }
                src={`/api/media/${block.media_id}?w=400`}
                alt=""
              />
              <button
                type="button"
                className="tlr-image-block-replace tlr-image-block-single-replace"
                onClick={() => void chooseInline()}
              >
                Replace
              </button>
            </span>
            {caption ? <p className="tlr-image-caption">{caption}</p> : null}
          </div>
        ) : (
          <Button variant="text" onClick={() => void chooseInline()}>
            Choose image
          </Button>
        )}
        {hasMedia ? (
          <Segmented
            label="Image fit"
            hideLabel
            className="tlr-image-block-fit"
            options={[...IMAGE_FIT_OPTIONS]}
            value={fitOf(block)}
            onChange={(fit) => onChange({ ...block, fit })}
          />
        ) : null}
        {altError ? <FieldError id={altId} message={altError} /> : null}
      </div>
    );
  }

  // ── Gallery variant: a read-only preview ─────────────────────────────────────
  const chosenName = (block.gallery_name ?? "").trim();
  const chosen = galleries.find((g) => g.name === chosenName);
  // Additional images = everything beyond the cover (the cover already shows in the summary).
  const additional = chosen ? chosen.itemMediaIds.slice(1) : [];

  return (
    <div className="tlr-image-block-editor" role="group" aria-label="Image block">
      {chosen && isUnresolvedBinding(chosenName, resolvableGalleryNames) ? (
        // The quiet half, mirroring MediaBlockEditor's: `chosen` is truthy because the picker
        // merges site ∪ page, but the renderer resolves the SITE registry alone (BIND-01), so
        // a page-level gallery previews here and renders as nothing.
        <p className="tlr-admin-hint">
          {unresolvedBindingMessage("gallery", chosenName, "panel")}
        </p>
      ) : null}
      {chosen ? (
        <div className="tlr-image-block-gallery-preview">
          {/* The display title, rendered exactly as it shows on-site (.tlr-gallery-title) —
              only when the gallery has one (John, 2026-07-10). */}
          {chosen.title ? <h2 className="tlr-gallery-title">{chosen.title}</h2> : null}

          {/* The gallery overview primitive, centered — caret/click open a read-only preview
              of the additional images; no remove (the block is a preview, not an editor). The
              "Replace" link rides on the title row (the summary's action slot). */}
          <div className="tlr-image-block-gallery-summary">
            <GallerySummary
              coverMediaId={chosen.coverMediaId}
              title={chosen.title || chosenName}
              count={chosen.count}
              layout={chosen.layout}
              open={galleryOpen}
              onToggle={() => setGalleryOpen((o) => !o)}
              bodyId={bodyId}
              action={
                <button
                  type="button"
                  className="tlr-image-block-replace"
                  onClick={() => setReplacing(true)}
                >
                  Replace
                </button>
              }
            />
          </div>

          {galleryOpen ? (
            additional.length > 0 ? (
              <ul id={bodyId} className="tlr-image-block-gallery-more">
                {additional.map((id, i) => (
                  <li key={i}>
                    <img
                      className="tlr-image-block-gallery-more-thumb"
                      src={`/api/media/${id}?w=300`}
                      alt=""
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <span id={bodyId} className="tlr-admin-hint">
                No additional images in this gallery.
              </span>
            )
          ) : null}
        </div>
      ) : (
        // The referenced gallery is gone (deleted in the Images tab) — honest empty + a re-pick.
        //
        // BACKLOG-0057: this said "This gallery is no longer available", which is true and
        // unactionable — it named neither the gallery nor where to fix it. An author with
        // four Image blocks could not tell which binding had gone without opening each one.
        <div className="tlr-image-block-gallery-preview">
          <span className="tlr-admin-hint">
            {unresolvedBindingMessage("gallery", chosenName, "panel")}
          </span>
          <button type="button" className="tlr-image-block-replace" onClick={() => setReplacing(true)}>
            Choose a gallery
          </button>
        </div>
      )}

      {/* Replace picker — the same GallerySummary rows as the +Panel picker; click swaps this
          block's gallery in place and closes (John, 2026-07-10). */}
      <SidePanel
        open={replacing}
        onClose={() => setReplacing(false)}
        title="Replace gallery"
        titleTransform="none"
      >
        {galleries.length > 0 ? (
          <ul className="tlr-add-list">
            {galleries.map((g) => (
              <li key={g.name}>
                <button
                  type="button"
                  className="tlr-add-choice tlr-add-choice--summary"
                  onClick={() => setGalleryName(g.name)}
                >
                  <GallerySummary
                    coverMediaId={g.coverMediaId}
                    title={g.title || g.name}
                    count={g.count}
                    layout={g.layout}
                  />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="tlr-admin-hint">
            No galleries yet — create one in the Images tab, then choose it here.
          </p>
        )}
      </SidePanel>
    </div>
  );
}
