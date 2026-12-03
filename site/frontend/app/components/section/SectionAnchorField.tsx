import { useEffect, useRef, useState, type ComponentProps, type CSSProperties } from "react";

import { TextInput } from "../primitives";
import { sectionAnchorError, withSectionAnchor } from "../../lib/section/section-anchor";
import { READING_COLUMN, SectionEditor } from "./SectionEditor";
import { SectionEyebrowField } from "./SectionEyebrowField";

// BACKLOG-0425 — the Section block in the stack: its editor, then its Anchor field at the foot.
// BACKLOG-0421 put the Eyebrow field ABOVE the editor: the line it sets renders above the h2.
//
// Placement is Jony's (AC-1, recorded in the backlog item): a quiet row below the add tray,
// start-aligned to the card, on every top-level Section, never revealed on focus (that reflows
// the stack, PQ-12) and never at the top (PQ-9). It lives HERE, not in SectionEditor, because
// that editor is also a callout body, a table cell and the Sellable pitch, none of which carry
// an anchor; and a new module rather than more lines in BlockStack (BACKLOG-0233).

type SectionEditorProps = ComponentProps<typeof SectionEditor>;

export function SectionBlockEditor({
  autoId,
  ...props
}: SectionEditorProps & { autoId?: string | null }) {
  return (
    <>
      <SectionEyebrowField block={props.block} onChange={props.onChange} />
      <SectionEditor {...props} />
      <SectionAnchorField
        block={props.block}
        onChange={props.onChange}
        autoId={autoId}
      />
    </>
  );
}

export function SectionAnchorField({
  block,
  onChange,
  autoId,
}: {
  block: SectionEditorProps["block"];
  onChange: SectionEditorProps["onChange"];
  /** The id the headline carries today (the heading registry's), shown as the placeholder. */
  autoId?: string | null;
}) {
  const stored = block.anchor ?? "";
  // The draft is the field's own state: a value that breaks the rule stays here and is never
  // sent (PQ-21). `sent` is the last value this field put on the block, so a change that came
  // from elsewhere (Undo, a reload) replaces the draft and an echo of our own edit does not.
  const [draft, setDraft] = useState(stored);
  const sent = useRef(stored);
  useEffect(() => {
    if (stored !== sent.current) {
      sent.current = stored;
      setDraft(stored);
    }
  }, [stored]);

  const narrow = block.image && block.keep_narrow;
  return (
    <div
      className="tlr-sec-anchor"
      data-keep-narrow={narrow ? "" : undefined}
      style={
        narrow ? ({ "--tlr-keep-narrow-width": `${READING_COLUMN}px` } as CSSProperties) : undefined
      }
    >
      <TextInput
        label="Anchor"
        value={draft}
        placeholder={autoId ?? undefined}
        maxLength={60}
        error={sectionAnchorError(draft)}
        onChange={(next) => {
          setDraft(next);
          if (sectionAnchorError(next) || next === stored) return;
          sent.current = next;
          onChange(withSectionAnchor(block, next));
        }}
      />
    </div>
  );
}
