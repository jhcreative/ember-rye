import { useState } from "react";
import { Button, TextInput, Pointer } from "../primitives";
import { CloseIcon } from "../icons/CloseIcon";
import type { CitationsBlock } from "../../lib/section/citations-block";
import {
  addCitation,
  removeCitation,
  moveCitation,
  updateCitation,
} from "../../lib/section/citations-block";

// CitationsBlockEditor (BLOCKS-09) — an ACCORDION of external sources (John, 2026-07-03).
// Each row collapses to its `[n]` + source line + the arrange controls, so the list stays
// scannable and reorderable; expanding one reveals its title/link/note fields (accordion —
// opening one collapses the rest). Adding a source opens it. The stable `cid` is minted on
// add and never shown — the reader sees the number, not the id.
export function CitationsBlockEditor({
  block,
  onChange,
}: {
  block: CitationsBlock;
  onChange: (block: CitationsBlock) => void;
}) {
  const citations = block.citations ?? [];
  const [openIndex, setOpenIndex] = useState(-1);

  function toggle(i: number) {
    setOpenIndex((cur) => (cur === i ? -1 : i));
  }
  function addAndOpen() {
    onChange(addCitation(block));
    setOpenIndex(citations.length);
  }

  return (
    <div className="tlr-citations-editor">
      <TextInput
        label="Sources Label"
        required
        value={block.title ?? ""}
        onChange={(next) => onChange({ ...block, title: next })}
        placeholder="Sources"
      />
      {citations.map((c, i) => {
        const open = openIndex === i;
        return (
          <div key={c.cid} className="tlr-citations-editor-item" data-open={open || undefined}>
            <div className="tlr-citations-editor-item-head">
              <button
                type="button"
                className="tlr-citations-editor-toggle"
                aria-expanded={open}
                onClick={() => toggle(i)}
              >
                <span className="tlr-citations-editor-num" aria-hidden="true">
                  [{i + 1}]
                </span>
                <span className="tlr-citations-editor-summary">
                  {(c.title ?? "").trim() || "New source"}
                </span>
                <Pointer
                  direction={open ? "up" : "down"}
                  className="tlr-citations-editor-caret"
                />
              </button>
              <div className="tlr-citations-editor-arrange" role="group" aria-label="Arrange source">
                <Button
                  variant="icon"
                  label="Move source up"
                  disabled={i === 0}
                  icon={<Pointer direction="up" />}
                  onClick={() => onChange(moveCitation(block, i, "up"))}
                />
                <Button
                  variant="icon"
                  label="Move source down"
                  disabled={i === citations.length - 1}
                  icon={<Pointer direction="down" />}
                  onClick={() => onChange(moveCitation(block, i, "down"))}
                />
                <Button
                  variant="icon"
                  label="Remove source"
                  icon={<CloseIcon />}
                  onClick={() => {
                    onChange(removeCitation(block, i));
                    setOpenIndex(-1);
                  }}
                  className="tlr-citations-editor-remove"
                />
              </div>
            </div>
            {/* Grid-rows collapse (0fr↔1fr) — same unfurl motion as the published disclosure;
                `inert` when collapsed so hidden fields aren't tab stops (John, 2026-07-03). */}
            <div className="tlr-citations-editor-collapse" data-open={open || undefined}>
              <div className="tlr-citations-editor-item-body" inert={!open || undefined}>
                <TextInput
                  label="Source"
                  value={c.title ?? ""}
                  onChange={(next) => onChange(updateCitation(block, i, { ...c, title: next }))}
                  placeholder="Smith, J. (2024). Small-business web patterns."
                />
                <TextInput
                  label="Link"
                  type="url"
                  value={c.url ?? ""}
                  onChange={(next) => onChange(updateCitation(block, i, { ...c, url: next || null }))}
                  placeholder="https://example.com/paper"
                />
                <TextInput
                  label="Note"
                  value={c.note ?? ""}
                  onChange={(next) => onChange(updateCitation(block, i, { ...c, note: next || null }))}
                  placeholder="Accessed 2026; see p. 12."
                />
              </div>
            </div>
          </div>
        );
      })}
      <Button variant="text" className="tlr-add-item" onClick={addAndOpen}>
        Add source
      </Button>
    </div>
  );
}
