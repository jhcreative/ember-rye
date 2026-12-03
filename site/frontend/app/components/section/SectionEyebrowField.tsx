import { useEffect, useId, useRef, useState, type ComponentProps, type CSSProperties } from "react";

import { TextInput } from "../primitives";
import { SECTION_EYEBROW_MAX, withSectionEyebrow } from "../../lib/section/section-eyebrow";
import { READING_COLUMN, type SectionEditor } from "./SectionEditor";

// BACKLOG-0421 — the Section's Eyebrow field: the context line the page shows above the
// headline, so the field sits above the headline too (it reads in the order it renders). On
// top-level Sections only, like the Anchor field, and for the same reason (SectionAnchorField):
// SectionEditor is also a callout body, a table cell and the Sellable pitch, none of which has
// an eyebrow. Always shown, never revealed on focus (PQ-12).

type SectionEditorProps = ComponentProps<typeof SectionEditor>;

export function SectionEyebrowField({
  block,
  onChange,
}: {
  block: SectionEditorProps["block"];
  onChange: SectionEditorProps["onChange"];
}) {
  const stored = block.eyebrow ?? "";
  // The draft keeps what the author typed (a trailing space mid-word); the block gets it
  // stripped. `sent` is the last value put on the block, so an echo of our own edit does not
  // replace the draft and a change from elsewhere (Undo, a reload) does (0425's pattern).
  const [draft, setDraft] = useState(stored);
  const sent = useRef(stored);
  useEffect(() => {
    if (stored !== sent.current) {
      sent.current = stored;
      setDraft(stored);
    }
  }, [stored]);
  const hintId = useId();

  const narrow = block.image && block.keep_narrow;
  return (
    <div
      className="tlr-sec-eyebrow"
      data-keep-narrow={narrow ? "" : undefined}
      style={
        narrow ? ({ "--tlr-keep-narrow-width": `${READING_COLUMN}px` } as CSSProperties) : undefined
      }
    >
      <TextInput
        label="Eyebrow"
        value={draft}
        maxLength={SECTION_EYEBROW_MAX}
        describedBy={hintId}
        onChange={(next) => {
          setDraft(next);
          const value = next.trim();
          if (value === stored) return;
          sent.current = value;
          onChange(withSectionEyebrow(block, value));
        }}
      />
      {/* PQ-26 / 0294 (≤ 60): the one thing the author cannot see from here — not a heading. */}
      <p id={hintId} className="tlr-admin-hint">
        Plain text above the headline; not part of the outline.
      </p>
    </div>
  );
}
