import { Pointer } from "../primitives";
import { CodeEditor, type CodeLanguage } from "./CodeEditor";

// One column of the three-column Code editor: a horizontal header (title + collapse
// disclosure) over a Monaco editor that fills the rest. The column never disappears —
// collapsed, it narrows to the touch-width strip (its Monaco gutter + this header stay
// visible). Width is owned by the parent (CodeColumns) and applied as the flex basis.
interface CodeColumnProps {
  title: string;
  language: CodeLanguage;
  value: string;
  onChange: (next: string) => void;
  onSave?: () => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  /** Rendered width in px (the parent's fit/rebalance result). */
  width: number;
  /** BACKLOG-0437: passed through to the editor (grow mode, a new block's caret). */
  onContentHeight?: (px: number) => void;
  caretAt?: { lineNumber: number; column: number };
  onCaretApplied?: () => void;
}

export function CodeColumn({
  title,
  language,
  value,
  onChange,
  onSave,
  collapsed,
  onToggleCollapse,
  width,
  onContentHeight,
  caretAt,
  onCaretApplied,
}: CodeColumnProps) {
  return (
    <div
      className="tlr-code-col"
      data-collapsed={collapsed || undefined}
      style={{ flex: `0 0 ${width}px` }}
    >
      <button
        type="button"
        className="tlr-code-col-header"
        onClick={onToggleCollapse}
        aria-expanded={!collapsed}
        aria-label={`${collapsed ? "Expand" : "Collapse"} ${title}`}
      >
        <span className="tlr-code-col-title">{title}</span>
        {/* Disclosure triangle: down = open, right = collapsed (decorative; the button
            owns the semantics via aria-expanded). */}
        <Pointer direction={collapsed ? "right" : "down"} />
      </button>
      {/* Monaco stays mounted even when collapsed (the gutter strip is the affordance) —
          automaticLayout shrinks it to the strip width. */}
      <div className="tlr-code-col-body">
        <CodeEditor
          value={value}
          language={language}
          onChange={onChange}
          onSave={onSave}
          ariaLabel={`${title} source`}
          onContentHeight={onContentHeight}
          caretAt={caretAt}
          onCaretApplied={onCaretApplied}
        />
      </div>
    </div>
  );
}
