import { useId } from "react";
import { TextInput, Textarea, Segmented, Button, useImagePicker } from "../primitives";
import type { SegmentedOption } from "../primitives";
import type { BlockquoteBlock } from "../../lib/section/blockquote";
import { safeHrefClient } from "../../lib/section/href-client";

type Background = BlockquoteBlock["background"];

const BG_OPTIONS: SegmentedOption<Background>[] = [
  { value: "plain", label: "Plain" },
  { value: "primary", label: "Primary" },
  { value: "image", label: "Image" },
];

// BlockquoteBlockEditor (BLOCKS-11) — a featured quote. A live centred PREVIEW renders the
// on-site composition exactly as it will publish (PQ-23) — the quote in its real `.tlr-quote`
// classes, the attribution row present ONLY when set, and the chosen background treatment
// (plain / primary / image) — above the controls that author it. The source link is validated
// own-UI (PQ-12 / FORMS-02) via the shared href mirror; the backend re-validates on save and
// its 422 still wins (ADR-0017 §5).
export function BlockquoteBlockEditor({
  block,
  onChange,
}: {
  block: BlockquoteBlock;
  onChange: (block: BlockquoteBlock) => void;
}) {
  const uid = useId();
  const pickImage = useImagePicker();
  const quote = block.quote ?? "";
  const attribution = block.attribution ?? "";
  const source = block.source ?? "";
  const sourceUrl = block.source_url ?? "";
  const bg: Background = block.background ?? "plain";
  const bgMediaId = block.background_media_id ?? null;

  // Own-UI href validation (AC-5): a present-but-unsafe link shows WHY, instantly. A blank
  // link is a legitimate "no link", not an error (safeHrefClient returns ok for blank).
  const hrefResult = safeHrefClient(sourceUrl);
  const sourceUrlError =
    sourceUrl.trim() !== "" && !hrefResult.ok ? hrefResult.message : undefined;

  // The attribution row renders only when the author has given a name and/or a source —
  // an anonymous pull-quote is just the quote (mirrors the server render, AC-3).
  const hasAttribRow = attribution.trim() !== "" || source.trim() !== "";

  // Choosing 'image' opens the picker immediately and commits 'image' only WITH a media
  // reference (the schema requires it, so autosave never 422s); cancelling leaves the current
  // background untouched. 'plain'/'primary' commit directly.
  async function chooseBackground(next: Background) {
    if (next === "image") {
      const r = await pickImage({ metadata: "none", title: "Background image" });
      if (!r) return;
      onChange({ ...block, background: "image", background_media_id: r.media_id });
      return;
    }
    onChange({ ...block, background: next });
  }

  async function changeBackgroundImage() {
    const r = await pickImage({ metadata: "none", title: "Background image" });
    if (!r) return;
    onChange({ ...block, background_media_id: r.media_id });
  }

  return (
    <div className="tlr-quote-editor">
      {/* Live preview — the on-site composition in its real classes + background (PQ-23). */}
      <figure className="tlr-quote tlr-quote-preview" data-bg={bg}>
        {bg === "image" && bgMediaId ? (
          <img
            className="tlr-quote-bg-img"
            src={`/api/media/${encodeURIComponent(bgMediaId)}?w=900`}
            alt=""
          />
        ) : null}
        <div className="tlr-quote-inner">
          <blockquote
            className={`tlr-quote-text${quote.trim() ? "" : " tlr-quote-text--empty"}`}
          >
            {quote.trim() ? (
              quote
            ) : (
              <span className="tlr-quote-placeholder">Your quote will appear here.</span>
            )}
          </blockquote>
          {hasAttribRow ? (
            <figcaption className="tlr-quote-cite">
              {attribution.trim()}
              {source.trim() ? (
                <>
                  {attribution.trim() ? ", " : null}
                  <cite>{source.trim()}</cite>
                </>
              ) : null}
            </figcaption>
          ) : null}
        </div>
      </figure>

      {/* F-pattern top row (John, 2026-07-15): the quote block (left, narrow) beside the
          format controls (right); on a small screen it collapses to a column (quote → format
          → attrs), condensing vertical space on desktop. */}
      <div className="tlr-quote-editor-top">
        <div className="tlr-quote-editor-quote">
          <Textarea
            id={`${uid}-quote`}
            label="Quote"
            value={quote}
            onChange={(next) => onChange({ ...block, quote: next })}
            placeholder="Add a quote…"
            rows={3}
          />
        </div>
        <div className="tlr-quote-editor-format">
          <Segmented
            label="Background"
            options={BG_OPTIONS}
            value={bg}
            onChange={(next) => void chooseBackground(next)}
          />
          {bg === "image" ? (
            <Button variant="text" className="tlr-add-item" onClick={() => void changeBackgroundImage()}>
              Change background image
            </Button>
          ) : null}
        </div>
      </div>

      {/* Attribution / source / link — full-width block below both. */}
      <div className="tlr-quote-editor-attrib">
        <TextInput
          id={`${uid}-attribution`}
          label="Attribution"
          value={attribution}
          onChange={(next) => onChange({ ...block, attribution: next || null })}
          placeholder="Who said it"
        />
        <TextInput
          id={`${uid}-source`}
          label="Source"
          value={source}
          onChange={(next) => onChange({ ...block, source: next || null })}
          placeholder="Role or publication"
        />
        <TextInput
          id={`${uid}-source-url`}
          label="Source link"
          type="url"
          value={sourceUrl}
          onChange={(next) => onChange({ ...block, source_url: next || null })}
          error={sourceUrlError}
          placeholder="https://…"
        />
      </div>
    </div>
  );
}
