import { TextInput } from "../primitives";
import { SectionEditor } from "./SectionEditor";
import {
  CALLOUT_OFFERS,
  MAX_CALLOUT_NODES,
  type CalloutBlock,
  calloutAsSection,
  sectionToCallout,
} from "../../lib/section/callout-block";

// CalloutBlockEditor (BACKLOG-0340) — a title field over the Section's own prose surface.
//
// The body is the SectionEditor in its `prose` variant, bridged (calloutAsSection /
// sectionToCallout): the same entries, caret, selection bubble (Bold · Italic · Link · Cite)
// and list rail — including the Numbered switch — that a Section has, offered only + Paragraph
// and + List. The frame previews the published aside (PQ-23): the same start-edge rule and
// measure as `.tlr-callout`.
export function CalloutBlockEditor({
  block,
  onChange,
  citations = [],
}: {
  block: CalloutBlock;
  onChange: (block: CalloutBlock) => void;
  citations?: { cid: string; title: string }[];
}) {
  return (
    <div className="tlr-callout-editor">
      <TextInput
        label="Callout Title"
        required
        value={block.title ?? ""}
        onChange={(next) => onChange({ ...block, title: next })}
        placeholder="How to use your test results"
        maxLength={120}
      />
      {(block.content ?? []).length >= MAX_CALLOUT_NODES ? (
        <p className="tlr-admin-hint">A callout holds 50 items at most.</p>
      ) : null}
      <div className="tlr-callout-editor-body" aria-label={`${block.title || "Callout"} body`} role="group">
        <SectionEditor
          variant="prose"
          offers={CALLOUT_OFFERS}
          block={calloutAsSection(block)}
          onChange={(next) => onChange(sectionToCallout(block, next))}
          band="desktop"
          citations={citations}
        />
      </div>
    </div>
  );
}
