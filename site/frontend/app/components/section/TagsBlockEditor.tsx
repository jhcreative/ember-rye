import type { components } from "../../lib/api/types.gen";
import type { TagsBlock } from "../../lib/section/tags-block";
import { TextInput } from "../primitives";

type TagRead = components["schemas"]["TagRead"];

// TagsBlockEditor (BLOCKS-09) — the in-place editor for the marker-only Tags block. The
// chip is the SAME primitive as the public page (identical pill + name), except the trailing
// badge shows an "×" (remove) instead of the published count (John, 2026-07-01). Clicking
// the × UNASSIGNS the tag from the page (drops it from the master form's `tag_slugs`, via
// onRemoveTag) — the block stores no list of its own, so the chip row, the header tag links,
// and the Content-tab checkboxes stay one truth. The chip itself is NOT a link here (a chip
// navigates only on the public page — PQ-10: the pointer behaviour differs by context).
export function TagsBlockEditor({
  block,
  onChange,
  allTags,
  tagSlugs,
  onRemoveTag,
}: {
  block: TagsBlock;
  onChange: (block: TagsBlock) => void;
  /** All tags (with published counts) — the source for each assigned chip's name + count. */
  allTags: TagRead[];
  /** The page's live assigned tag slugs (the master form's tag_slugs). */
  tagSlugs: string[];
  /** Unassign a tag from the page (removes the slug from tag_slugs). */
  onRemoveTag: (slug: string) => void;
}) {
  // Resolve the assigned slugs to full tags IN THE ORDER they'll render publicly (the
  // live form order). An unknown slug (deleted tag not yet reconciled) is skipped.
  const assigned = tagSlugs
    .map((slug) => allTags.find((t) => t.slug === slug))
    .filter((t): t is TagRead => Boolean(t));

  return (
    <div className="tlr-tags-block-editor">
      <TextInput
        label="Lead-in label"
        value={block.label ?? ""}
        onChange={(next) => onChange({ ...block, label: next || null })}
        placeholder="e.g. Tagged"
      />
      {assigned.length === 0 ? (
        <p className="tlr-admin-hint">
          This page has no tags yet. Assign tags in the Content tab — they’ll appear here as
          chips, and on the public page they link to each tag’s hub.
        </p>
      ) : (
        <div className="tlr-tags-block-chips" role="list">
          {assigned.map((t) => (
            <span key={t.slug} className="tlr-tag-chip tlr-tag-chip--editable" role="listitem">
              <span className="tlr-tag-chip-name">{t.name}</span>
              {/* Same slot as the public count badge — an "×" that removes on click. */}
              <button
                type="button"
                className="tlr-tag-chip-count tlr-tag-chip-x"
                onClick={() => onRemoveTag(t.slug)}
                aria-label={`Remove tag ${t.name} from this page`}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
