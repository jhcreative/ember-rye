import "./text-block-editors.scss";
import { SectionEditor } from "./SectionEditor";
import {
  type SmallprintBlock,
  sectionToSmallprint,
  smallprintAsSection,
} from "../../lib/section/smallprint";

const NO_OFFERS = [] as const;

// SmallprintBlockEditor (BACKLOG-0414) — one paragraph of fine print, edited in place on the
// Section's own prose surface with no foot offers (the table cell's surface): the same caret and
// selection bubble (Bold · Italic · Link · Cite) a paragraph has, and no heading, list or second
// paragraph to add. The frame wears the published size and muted colour (PQ-23). A tool's marker
// is shown, read-only, so an author knows a later run of that tool rewrites this block.
export function SmallprintBlockEditor({
  block,
  onChange,
  citations = [],
}: {
  block: SmallprintBlock;
  onChange: (block: SmallprintBlock) => void;
  citations?: { cid: string; title: string }[];
}) {
  return (
    <div className="tlr-smallprint-editor">
      <div className="tlr-smallprint-editor-body" role="group" aria-label="Small print">
        <SectionEditor
          variant="prose"
          offers={NO_OFFERS}
          block={smallprintAsSection(block)}
          onChange={(next) => onChange(sectionToSmallprint(block, next))}
          band="desktop"
          citations={citations}
        />
      </div>
      {block.marker ? (
        <p className="tlr-admin-hint">
          Marked <code>{block.marker}</code>: the tool that wrote it keeps it up to date.
        </p>
      ) : null}
    </div>
  );
}
