import type { TableOfContentsBlock } from "../../lib/section/toc-block";
import type { TocHeading } from "../../lib/heading-registry";
import { TextInput } from "../primitives";

// TocBlockEditor (BLOCKS-09) — the in-place editor for the DERIVED Table-of-Contents block.
// There are no entries to author: the TOC lists the page's Section headings automatically.
// The editor offers the optional disclosure label and a live, read-only preview of the
// headings it will link (so the author sees what it resolves to as they write Sections).
export function TocBlockEditor({
  block,
  onChange,
  headings,
}: {
  block: TableOfContentsBlock;
  onChange: (block: TableOfContentsBlock) => void;
  /** Live preview of the page's Section headings, derived from the sibling blocks. */
  headings: TocHeading[];
}) {
  return (
    <div className="tlr-toc-editor">
      <TextInput
        label="Heading label"
        value={block.title ?? ""}
        onChange={(next) => onChange({ ...block, title: next || null })}
        placeholder="On this page"
      />
      {headings.length === 0 ? (
        <p className="tlr-admin-hint">
          No Section headlines on this page yet — the contents list is empty until there are.
        </p>
      ) : (
        <ol className="tlr-toc-editor-preview" aria-label="Headings this block will link">
          {headings.map((h, i) => (
            <li key={i} className={`tlr-toc-item--h${h.level}`}>
              {h.text}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
