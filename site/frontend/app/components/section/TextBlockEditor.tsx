import { CodeSampleBlockEditor } from "./CodeSampleBlockEditor";
import { SmallprintBlockEditor } from "./SmallprintBlockEditor";
import { FactsBlockEditor } from "./FactsBlockEditor";
import type { FactsBlock } from "../../lib/section/facts-block";
import type { CodeSampleBlock } from "../../lib/section/code-sample";
import type { SmallprintBlock } from "../../lib/section/smallprint";

// The plain-text blocks' editors (v1.1.0: the code sample 0417, the small print 0414),
// dispatched OUTSIDE BlockStack.tsx, which sits at its BACKLOG-0233 limit and may not grow.
// BlockStack hands any block its own chain does not name to this; a type with no editor anywhere
// still gets the labelled placeholder, so the stack stays honest about what it holds.
export function TextBlockEditor({
  block,
  onChange,
  citations,
}: {
  block: { type: string };
  onChange: (block: { type: string }) => void;
  citations?: { cid: string; title: string }[];
}) {
  if (block.type === "code_sample") {
    return <CodeSampleBlockEditor block={block as CodeSampleBlock} onChange={onChange} />;
  }
  if (block.type === "facts") {
    return <FactsBlockEditor block={block as FactsBlock} onChange={onChange} />;
  }
  if (block.type === "smallprint") {
    return (
      <SmallprintBlockEditor block={block as SmallprintBlock} onChange={onChange} citations={citations} />
    );
  }
  return (
    <div className="tlr-blockstack-placeholder">
      {block.type} block — editing arrives in a later story.
    </div>
  );
}
