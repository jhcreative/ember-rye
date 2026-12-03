import { useEffect, useRef, useState } from "react";

import { CodeColumns } from "../code/CodeColumns";
import { type CodeBlock, STARTER_CARET, isUntouchedStarter } from "../../lib/section/code-block";

// CodeBlockEditor (John, 2026-07-03) — a single raw-code block edited by the SAME
// three-panel, collapsible HTML/SCSS/JS editor as the page-level Code mode (CodeColumns),
// but inline in the block stack. Since BACKLOG-0437 it starts short and grows with its code
// (CodeColumns' grow mode). The three buffers bind to the block's own html/scss/js
// (block-scoped trust, ADR-0005).
//
// `justAdded` is the stack's "this block was just inserted" flag. When it turns on for a block
// that is still its starter, the caret goes on the blank line inside its HTML container, ready
// to type. It is watched, not read at mount: the stack keys blocks by index, so a block inserted
// above another Code block arrives in THAT block's mounted editor (found on Tier 3). The caret is
// CONSUMED when the editor applies it (0437 review M-1), so a rebuild for another tab or across
// the narrow breakpoint never places it again or steals focus.
export function CodeBlockEditor({
  block,
  onChange,
  justAdded = false,
}: {
  block: CodeBlock;
  onChange: (block: CodeBlock) => void;
  justAdded?: boolean;
}) {
  const [caretAt, setCaretAt] = useState<typeof STARTER_CARET | undefined>(undefined);
  const blockRef = useRef(block);
  blockRef.current = block;
  useEffect(() => {
    if (justAdded && isUntouchedStarter(blockRef.current)) setCaretAt(STARTER_CARET);
  }, [justAdded]);
  return (
    <div className="tlr-code-block-editor">
      <CodeColumns
        grow
        caretAt={caretAt}
        onCaretApplied={() => setCaretAt(undefined)}
        buffers={{
          html: { value: block.html ?? "", onChange: (v) => onChange({ ...block, html: v }) },
          scss: { value: block.scss ?? "", onChange: (v) => onChange({ ...block, scss: v }) },
          js: { value: block.js ?? "", onChange: (v) => onChange({ ...block, js: v }) },
        }}
      />
    </div>
  );
}
