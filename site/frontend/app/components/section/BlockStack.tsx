import "./section-editor.scss";
import { useEffect, useRef, useState } from "react";
import { Button, Pointer, SidePanel, GallerySummary, useImagePicker,
  DeleteButton,
} from "../primitives";
import {
  type StackBlock,
  insertBlock,
  moveBlock,
  newSectionBlock,
  pinnedInsertIndex,
  removeBlock,
  replaceBlock,
} from "../../lib/section/block-stack";
import { galleryHoldsTheSave, heldBackReason, riskMessage, savedBlockAtRisk, type SectionBlock } from "../../lib/section/section-model";
import { type ImageBlock, type GalleryPreview } from "../../lib/section/image-block";
import { type MediaBlock } from "../../lib/section/media-block";
import { type TagsBlock } from "../../lib/section/tags-block";
import { type TableOfContentsBlock } from "../../lib/section/toc-block";
import { type FaqBlock } from "../../lib/section/faq-block";
import { type CitationsBlock } from "../../lib/section/citations-block";
import { type BlockquoteBlock } from "../../lib/section/blockquote";
import { type SignupBlock } from "../../lib/section/signup";
import { type VideoBlock } from "../../lib/section/video";
import { collectHeadings } from "../../lib/heading-registry";
import type { MediaItem } from "../../routes/workbench.$slug";
import type { components } from "../../lib/api/types.gen";
import {
  type FloatBand,
  bandForWidth,
  DEFAULT_COLUMN,
  READING_COLUMN,
  MIN_COLUMN,
  GUTTER_RESERVE,
} from "./SectionEditor";
import { WidthHandle } from "./WidthHandle";
import { withSources } from "../../lib/section/section-clipboard";
import type { PastedSources } from "./useSectionClipboard";
import { SectionBlockEditor } from "./SectionAnchorField";
import {
  isUnresolvedBinding,
  unresolvedBindingMessage,
} from "../../lib/section/unresolved-binding";
import { ImageBlockEditor } from "./ImageBlockEditor";
import { MediaBlockEditor, type FeedMeta } from "./MediaBlockEditor";
import { PanelBlockEditor, type PanelBlockShape } from "./PanelBlockEditor";
import { TagsBlockEditor } from "./TagsBlockEditor";
import { TocBlockEditor } from "./TocBlockEditor";
import { FaqBlockEditor } from "./FaqBlockEditor";
import { AddHere, blockIdentity } from "./AddHere";
import { CitationsBlockEditor } from "./CitationsBlockEditor";
import { useMovedInsert } from "./useMovedInsert";
import { BlockquoteBlockEditor } from "./BlockquoteBlockEditor";
import { SignupBlockEditor } from "./SignupBlockEditor";
import { VideoBlockEditor } from "./VideoBlockEditor";
import { sectionAnchorOptions } from "../../lib/section/video-timeline";
import { VideoGalleryEditor } from "./VideoGalleryEditor";
import { VideoChoicePane } from "./VideoChoicePane";
import { countVideoGalleries, type VideoGalleryBlock } from "../../lib/section/video-gallery";
import { CodeBlockEditor } from "./CodeBlockEditor";
import { type CodeBlock } from "../../lib/section/code-block";
import { type TableBlock } from "../../lib/section/table-block";
import { type CalloutBlock } from "../../lib/section/callout-block";
import { type BlockChoice, BLOCK_TABS, emptyLeafBlock, tabChoices } from "../../lib/section/block-choices";
import { useWorkbenchRole } from "../../lib/use-workbench-role";
import { BLOCK_PANEL_ID, BlockTabs, blockTabId } from "./BlockTabs";
import { TableBlockEditor } from "./TableBlockEditor";
import { CalloutBlockEditor } from "./CalloutBlockEditor";
import { TextBlockEditor } from "./TextBlockEditor";

type TagRead = components["schemas"]["TagRead"];

// BlockStack (AC-9 / Jony §5) — the OUTER "arranging" altitude, shared by all four
// block types. A single gesture down the left of the stack: one reorder handle per
// block (Move up / Move down, the SAME Pointer-icon vocabulary as the pages-table
// ReorderControls — keyboard-operable by construction, no drag dependency), an
// inline `+` between blocks to add, and a quiet remove.
//
// In-place, never modal (AC-9): a Section is edited RIGHT HERE in the stack via the
// embedded SectionEditor — clicking into the prose is writing, the surrounding
// handles are arranging. There is no dialog for Section content.
//
// Shared infrastructure (story §"Technical notes"): the stack is typed on the
// common `StackBlock` discriminator and only renders block bodies by type. BLOCKS-04
// (Image) and BLOCKS-05 add their own body renderer in the `switch` below — the
// arrange gesture (move/add/remove) is reused unchanged.

// The editable block union. This story authors Section; the others are placeholders
// the stack arranges but does not yet edit (their editors land in BLOCKS-04/05).
export type EditableBlock = StackBlock;

// The add panel's title per secondary step — the step's own name, so Back has somewhere to return.
const STEP_TITLES: Record<NonNullable<BlockChoice["secondary"]>, string> = {
  image: "Image or Gallery",
  video: "Video or Gallery",
  feed: "Choose a feed",
  panel: "CTA Stay — choose a feed",
};

interface BlockStackProps {
  blocks: EditableBlock[];
  onChange: (blocks: EditableBlock[]) => void;
  /** The media library, threaded to the Section editor for float inserts (BLOCKS-04)
   *  and to the Image-block editor for the single-image pick (BLOCKS-05). */
  allImages?: MediaItem[];
  /** The page's galleries summarised (cover/title/count/layout/items) — the +Panel picker
   *  rows and each Image block's preview (BLOCKS-05, John 2026-07-10). */
  galleries?: GalleryPreview[];
  /** Feed binding names for the Feed block's picker (FEEDS-02c) — this page's own AND the
   *  site-level registry, merged by the caller (workbench.$slug.code.tsx, 2026-08-18). */
  feedNames?: string[];
  /** BACKLOG-0057 — the SITE registries' names: what `render-page.server.ts` can actually
   *  resolve. Deliberately NOT the merged picker lists above, which offer page-level
   *  bindings the renderer has not read since BIND-01. */
  resolvableFeedNames?: string[];
  resolvableGalleryNames?: string[];
  /** Feed bindings (name + optional headline title + default count) — the Feed block
   *  config shows the binding's own title/window + a Replace picker (FEEDS-03). Same merge
   *  as `feedNames` above. */
  feeds?: FeedMeta[];
  /** All tags (with published counts) — the Tags block editor resolves the page's assigned
   *  slugs to chips (name + count) from this (BLOCKS-09). */
  allTags?: TagRead[];
  /** The page's live assigned tag slugs (the master form's tag_slugs) — the Tags block
   *  reflects these; removing a chip drops one via onRemoveTag. */
  tagSlugs?: string[];
  /** Unassign a tag from the page (drops the slug from tag_slugs). */
  onRemoveTag?: (slug: string) => void;
  /** The shared preview width — CONTROLLED by the Content tab now (John, 2026-06-26) so
   *  the px·band readout can live in the mode row, not on the handle. The stack still
   *  owns the room measurement (maxWidth) + the auto-fit, calling back through these. */
  columnWidth: number;
  onColumnWidth: (width: number) => void;
  /** What the last save persisted (BACKLOG-0340 review): a saved block made incomplete says
   *  "Changes not saved", not "Not saved yet" — the save is held, not the block dropped. */
  savedBlocks?: { type: string }[];
  /** The page title, rendered (read-only) as the centred heading at the TOP of the stack
   *  — WYSIWYG parity with the public page (John, 2026-06-26). Edited in the Page tab. */
  title?: string;
}

// The per-block reorder control — the pages-table vocabulary (role=group, Move up /
// Move down icon Buttons disabled at the ends), but acting on the in-memory stack
// rather than a server PUT. Identical for every block type.
function BlockReorder({
  index,
  count,
  onMove,
}: {
  index: number;
  count: number;
  onMove: (direction: "up" | "down") => void;
}) {
  return (
    <div className="tlr-blockstack-reorder" role="group" aria-label="Reorder block">
      <Button
        variant="icon"
        label="Move block up"
        disabled={index === 0}
        icon={<Pointer direction="up" />}
        onClick={() => onMove("up")}
      />
      <Button
        variant="icon"
        label="Move block down"
        disabled={index === count - 1}
        icon={<Pointer direction="down" />}
        onClick={() => onMove("down")}
      />
    </div>
  );
}

export function BlockStack({
  blocks,
  onChange,
  allImages = [],
  galleries = [],
  feedNames = [],
  resolvableFeedNames = [],
  resolvableGalleryNames = [],
  feeds = [],
  allTags = [],
  tagSlugs = [],
  onRemoveTag,
  columnWidth,
  onColumnWidth,
  savedBlocks = [],
  title,
}: BlockStackProps) {
  const atRisk = savedBlockAtRisk(blocks, savedBlocks);
  const heldBack = (b: EditableBlock): string | null => {
    const reason = heldBackReason(b);
    if (atRisk && reason !== null && riskMessage(b) === atRisk) return atRisk;
    // BACKLOG-0396: a gallery that persists may still hold the save, for a film the author changed.
    return atRisk && galleryHoldsTheSave(b, atRisk) ? atRisk : reason;
  };
  // ── The ONE shared width (John, 2026-06-25) ──────────────────────────────────
  // The stack applies a SINGLE column width to EVERY section frame at once via
  // --tlr-col-width on the frame (CSS custom props inherit, so each .tlr-sec-editor
  // picks it up without per-section plumbing). The width is CONTROLLED by the Content
  // tab (John, 2026-06-26) so the px·band readout can render in the mode row; the stack
  // still owns the room measurement + the auto-fit and reports back via onColumnWidth.
  // `band` is derived once and passed to each SectionEditor (applied as data-band).
  // The available room (frame width) — the handle's upper bound. Stays live even after
  // the author grabs the handle (grabbing only freezes the auto-fit, not the measure).
  const [maxWidth, setMaxWidth] = useState(DEFAULT_COLUMN);
  const band: FloatBand = bandForWidth(columnWidth);
  // Route the controlled setter + current width through refs so the mount-only
  // ResizeObserver effect always reads the latest without re-subscribing.
  const onColumnWidthRef = useRef(onColumnWidth);
  onColumnWidthRef.current = onColumnWidth;
  const columnWidthRef = useRef(columnWidth);
  columnWidthRef.current = columnWidth;

  // The effective column cap (John, 2026-07-03): a page with NO image in any Section previews
  // at the reading measure (PUBLIC_MEASURE, 720px since 2026-09-08), mirroring the public
  // .tlr-page-column binding; add an image and it opens to the full DEFAULT_COLUMN image column. Routed through a ref so the mount-only
  // ResizeObserver reads the latest, and a dedicated effect re-fits when it flips.
  const hasImageSection = blocks.some(
    (b) => b.type === "section" && Boolean((b as SectionBlock).image),
  );
  const maxColumn = hasImageSection ? DEFAULT_COLUMN : READING_COLUMN;
  const maxColumnRef = useRef(maxColumn);
  maxColumnRef.current = maxColumn;

  // Once the author grabs the handle, the measure effect yields the width to them
  // (it stops snapping to room on resize). The frame is what we measure now (it owns
  // the full available width), not any single section shell.
  const grabbed = useRef(false);
  const frameRef = useRef<HTMLDivElement>(null);

  // Track the available room so the composition responds to a real viewport resize
  // until the author grabs the handle (AC-11) — mirrored up from the old per-section
  // effect; the frame is the full-width measure now.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === "undefined") return;
    const sync = () => {
      const room = frameRef.current?.clientWidth ?? 0;
      if (room <= 0) return;
      // RESPONSIVE to the ACTUAL viewport (John, 2026-06-26): the column's max is the room
      // MINUS a reserved gutter on each side (for the controls + rule) and never above the
      // content column — so the blocks can't fill edge-to-edge and there's no horizontal
      // scroll ≥768px. This is recomputed on every resize.
      const maxCol = Math.max(
        MIN_COLUMN,
        Math.min(maxColumnRef.current, room - 2 * GUTTER_RESERVE),
      );
      setMaxWidth(maxCol);
      // Ungrabbed → auto-fit to the max. Grabbed → keep the author's width but CLAMP DOWN to
      // the new max so a shrunk viewport shrinks the preview; growing the viewport back does
      // NOT auto-grow it (the shrunk width is the new intent — John's resize-memory call).
      onColumnWidthRef.current(
        grabbed.current ? Math.min(columnWidthRef.current, maxCol) : maxCol,
      );
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(frame);
    return () => ro.disconnect();
  }, []);

  // Re-fit when the effective cap flips (an image added to / removed from a Section swaps the
  // reading measure ↔ the image column — PUBLIC_MEASURE ↔ DEFAULT_COLUMN) — John, 2026-07-03.
  useEffect(() => {
    const room = frameRef.current?.clientWidth ?? 0;
    if (room <= 0) return;
    const maxCol = Math.max(MIN_COLUMN, Math.min(maxColumn, room - 2 * GUTTER_RESERVE));
    setMaxWidth(maxCol);
    onColumnWidthRef.current(
      grabbed.current ? Math.min(columnWidthRef.current, maxCol) : maxCol,
    );
  }, [maxColumn]);

  // ── Add-panel state (John, 2026-07-01) ───────────────────────────────────────
  // ONE `+` per slot opens a right-docked SidePanel with the vertical block list. `addAt`
  // is the target insertion index (null = closed); `addStep` is the panel level ("root"
  // list, or the Image/Feed secondary "which one?" pick). `animateAt` flags the just-
  // inserted block for its one-shot entrance animation.
  const pickImage = useImagePicker();
  const [addAt, setAddAt] = useState<number | null>(null);
  const [addStep, setAddStep] = useState<"root" | NonNullable<BlockChoice["secondary"]>>("root");
  // Text on every open; kept across a secondary step, so Back returns to the tab it came from.
  const [addTab, setAddTab] = useState(BLOCK_TABS[0].id);
  const role = useWorkbenchRole();
  const tabs = BLOCK_TABS.filter((tab) => tabChoices(tab, role).length > 0);
  const openTab = tabs.find((tab) => tab.id === addTab) ?? tabs[0];
  // The last secondary pick opened — kept while stepping BACK to root so the secondary pane
  // still has its content to slide out with (the root/secondary panes are both mounted and
  // slide as a track; ADR-0019 wayfinding — left = back, forward = deeper).
  const lastSecondary = useRef<NonNullable<BlockChoice["secondary"]>>("image");
  if (addStep !== "root") lastSecondary.current = addStep;
  const [animateAt, setAnimateAt] = useState<number | null>(null);
  const moveNote = useMovedInsert(frameRef); // BACKLOG-0446 AC-2
  const moved = moveNote.moved;

  function move(index: number, direction: "up" | "down") {
    moveNote.clear(); // its index would point at another block
    onChange(moveBlock(blocks, index, direction));
  }
  function openPanel(at: number) {
    setAddAt(at);
    setAddStep("root");
    setAddTab(BLOCK_TABS[0].id);
  }
  function closePanel() {
    setAddAt(null);
    setAddStep("root");
  }
  function makeLeaf(type: string): EditableBlock {
    return emptyLeafBlock(type, blocks) as EditableBlock; // the page's blocks: a Code block's feature-N
  }
  // Insert the chosen block at the panel's target slot, flag it for the entrance
  // animation, and close the panel — the "single click creates + closes" flow.
  //
  // BLOCKS-13 AC-04: the target slot is CLAMPED through pinnedInsertIndex first, not used
  // raw — a citations block always ends up last (new one, or an existing one staying put),
  // and nothing new can be inserted after one.
  function insertAndClose(block: EditableBlock) {
    if (addAt === null) return;
    const at = pinnedInsertIndex(blocks, addAt, block.type);
    onChange(insertBlock(blocks, at, block));
    moveNote.record(at, addAt, blocks); // BACKLOG-0446 AC-2
    // Cleared on a timer, not on animationend: under reduced motion no animation runs (0437 L-2).
    setAnimateAt(at);
    window.setTimeout(() => setAnimateAt((a) => (a === at ? null : a)), 1000);
    closePanel();
  }
  // Root-list click: a leaf creates-and-closes; Image/Video/Feed step into their secondary pick.
  function chooseRoot(choice: BlockChoice) {
    if (choice.secondary) {
      setAddStep(choice.secondary);
      return;
    }
    insertAndClose(makeLeaf(choice.type));
  }
  // "Single image" — open the shared picker (full metadata) straight away and insert the block
  // WITH the chosen image; no empty "Choose image" placeholder step (John, 2026-07-10).
  // Cancelling the picker leaves the +Panel open on its secondary pick (nothing inserted).
  async function chooseSingleImage() {
    const r = await pickImage({ metadata: "full", title: "Image" });
    if (!r) return;
    insertAndClose({
      type: "image",
      media_id: r.media_id,
      alt: r.alt ?? "",
      title: r.title,
      caption: r.caption,
      fit: "cover", // BACKLOG-0201 — born cropped; "Whole image" is the block's own opt-in
    } as EditableBlock);
  }
  function remove(index: number) {
    // Removing a block is a form edit → the parent autosaves and raises the ONE unified save
    // Toast, whose Undo restores the pre-save snapshot (which still holds this block). So
    // there is no bespoke block-removal toast here anymore (John, 2026-07-20).
    moveNote.clear();
    onChange(removeBlock(blocks, index));
  }
  // 0452: a paste that brings sources adds them in the SAME change (two onChange calls from one
  // `blocks` would let the second overwrite the first).
  function replaceAt(index: number, block: EditableBlock, sources?: PastedSources) {
    onChange(withSources(replaceBlock(blocks, index, block), sources));
  }

  // Live TOC preview (BLOCKS-09): the same registry the public render uses, so the editor
  // shows exactly the headings a Table-of-Contents block will link. Derived from the live
  // stack, so it updates as the author edits Section headlines.
  const { headings: tocHeadings, idsByBlock } = collectHeadings(blocks);

  // BACKLOG-0057 — one notice per block, or null. Computed once per render against the SITE
  // registries (`resolvable*Names`), which is what `render-page.server.ts` resolves; the
  // merged `feeds`/`galleries` above are the PICKER's list and include page-level bindings
  // the renderer has not read since BIND-01. A notice derived from the picker's list would
  // stay silent on exactly the blocks that render as nothing.
  const unresolvedNotices: (string | null)[] = blocks.map((b) => {
    // `panel` and `media` blocks both carry a feed_name; `image` carries a gallery_name.
    const feedName =
      b.type === "media" || b.type === "panel"
        ? ((b as { feed_name?: string }).feed_name ?? null)
        : null;
    if (feedName !== null) {
      return isUnresolvedBinding(feedName, resolvableFeedNames)
        ? unresolvedBindingMessage("feed", feedName, "stack")
        : null;
    }
    if (b.type === "image") {
      const galleryName = (b as { gallery_name?: string }).gallery_name ?? null;
      return isUnresolvedBinding(galleryName, resolvableGalleryNames)
        ? unresolvedBindingMessage("gallery", galleryName ?? "", "stack")
        : null;
    }
    return null;
  });

  // BLOCKS-10: the page's citations (from the FIRST Citations block) — threaded to every
  // Section editor so a paragraph can insert an inline `[n]` reference. Derived from the
  // live stack, so a source added/renamed in a Citations block is offered immediately.
  const citations =
    (blocks.find((b) => b.type === "citations") as CitationsBlock | undefined)?.citations?.map(
      (c) => ({ cid: c.cid, title: c.title, url: c.url ?? null, note: c.note ?? null }), // 0452: whole records
    ) ?? [];

  return (
    <div
      ref={frameRef}
      className="tlr-blockstack"
      // The ONE shared width: set here, inherited by every .tlr-sec-editor below.
      style={{ ["--tlr-col-width" as string]: `${columnWidth}px` }}
    >
      {/* The page title heading — centred in the content column, read-only here (edited
          in the Page tab). Col-width centred like the block bodies, so it tracks the
          preview width; same class as the public page → WYSIWYG parity (John, 2026-06-26). */}
      {title ? (
        <h1 className="tlr-page-title-display tlr-blockstack-title">{title}</h1>
      ) : null}

      {/* Add at the very top of the stack. */}
      <AddHere at={0} onOpen={openPanel} slot={blocks.length > 0 ? `before ${blockIdentity(blocks[0], 1)}` : "at end"} />

      {blocks.map((block, index) => (
        <div
          key={index}
          className="tlr-blockstack-item"
          // One-shot entrance animation on the just-inserted block (John, 2026-07-01):
          // the new block occupies index `at` after insertion, so index === animateAt is it.
          data-just-added={animateAt === index ? "" : undefined}
        >
          {/* Left rail: the arrange gesture — identical for every block type, EXCEPT the
              reorder control (BLOCKS-13 AC-02): a citations block is workbench-pinned to the
              last slot (AC-04) with no move gesture at all, so it gets no up/down group —
              omitted entirely rather than rendered-and-disabled, so a screen reader never
              meets a labelled "Reorder block" group whose two buttons can never do anything
              (AC-05's dead-control-group concern). Delete is untouched (AC-03). */}
          <div className="tlr-blockstack-rail" contentEditable={false}>
            {block.type !== "citations" ? (
              <BlockReorder index={index} count={blocks.length} onMove={(d) => move(index, d)} />
            ) : null}
            {/* Icon button (John, 2026-06-26): quiet grey at rest — matching the hairline
                handle's restraint — revealing its danger red only on hover/focus, styled
                via .tlr-blockstack-remove (so no resting tone="danger"). */}
            <DeleteButton
              label="Remove block"
              onClick={() => remove(index)}
              className="tlr-blockstack-remove"
            />
          </div>

          {/* Body: the in-place editor for this block type. */}
          <div className="tlr-blockstack-body">
            {/* BACKLOG-0057 — a block whose binding no longer resolves reads as unresolved
                HERE as well as in its config panel, because the stack is where an author
                scans a page and the panel is where they have already gone looking. The
                renderer draws an honest empty for this (PQ-5, unchanged); before this line
                the only record of it was a container log. */}
            {unresolvedNotices[index] ? (
              <p className="tlr-admin-hint tlr-blockstack-unresolved">
                {unresolvedNotices[index]}
              </p>
            ) : null}
            {/* BACKLOG-0098 — a block the save boundary holds back says so, from the SAME rule
                that holds it back (heldBackReason). Without it, an empty Signup under its
                placeholder title looked finished and was gone on reload. */}
            {heldBack(block) ? (
              <p className="tlr-admin-hint tlr-blockstack-heldback">{heldBack(block)}</p>
            ) : null}
            {moved?.at === index ? (
              <p className="tlr-admin-hint" role="status">
                {moved.note}
              </p>
            ) : null}
            {block.type === "section" ? (
              <SectionBlockEditor
                block={block as SectionBlock}
                ordinal={index + 1} autoId={idsByBlock.get(index)?.headline}
                onChange={(b, sources) => replaceAt(index, b as EditableBlock, sources)}
                band={band}
                allImages={allImages}
                citations={citations}
                adoptsSources
                pageIsWide={hasImageSection}
              />
            ) : block.type === "image" ? (
              <ImageBlockEditor
                block={block as ImageBlock}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
                galleries={galleries}
                resolvableGalleryNames={resolvableGalleryNames}
              />
            ) : block.type === "panel" ? (
              <PanelBlockEditor
                block={block as unknown as PanelBlockShape}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
                feeds={feeds}
              />
            ) : block.type === "media" ? (
              <MediaBlockEditor
                block={block as MediaBlock}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
                feeds={feeds}
                resolvableFeedNames={resolvableFeedNames}
              />
            ) : block.type === "tags" ? (
              <TagsBlockEditor
                block={block as TagsBlock}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
                allTags={allTags}
                tagSlugs={tagSlugs}
                onRemoveTag={(slug) => onRemoveTag?.(slug)}
              />
            ) : block.type === "toc" ? (
              <TocBlockEditor
                block={block as TableOfContentsBlock}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
                headings={tocHeadings}
              />
            ) : block.type === "faq" ? (
              <FaqBlockEditor
                block={block as FaqBlock}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
              />
            ) : block.type === "citations" ? (
              <CitationsBlockEditor
                block={block as CitationsBlock}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
              />
            ) : block.type === "table" ? (
              <TableBlockEditor
                block={block as TableBlock}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
                citations={citations}
              />
            ) : block.type === "callout" ? (
              <CalloutBlockEditor
                block={block as CalloutBlock}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
                citations={citations}
              />
            ) : block.type === "blockquote" ? (
              <BlockquoteBlockEditor
                block={block as BlockquoteBlock}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
              />
            ) : block.type === "signup" ? (
              <SignupBlockEditor
                block={block as SignupBlock}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
              />
            ) : block.type === "video" ? (
              <VideoBlockEditor
                block={block as VideoBlock}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
                anchors={sectionAnchorOptions(blocks)} // BACKLOG-0498: the Transcript's choices
              />
            ) : block.type === "video_gallery" ? (
              <VideoGalleryEditor
                block={block as VideoGalleryBlock}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
              />
            ) : block.type === "code" ? (
              <CodeBlockEditor
                block={block as CodeBlock} justAdded={animateAt === index}
                onChange={(b) => replaceAt(index, b as EditableBlock)}
              />
            ) : (
              // The plain-text blocks (TextBlockEditor.tsx), else a labelled placeholder.
              <TextBlockEditor block={block} citations={citations} onChange={(b) => replaceAt(index, b as EditableBlock)} />
            )}
          </div>

          {/* Add below this block. */}
          <AddHere
            at={index + 1}
            onOpen={openPanel}
            slot={
              index + 1 < blocks.length
                ? `before ${blockIdentity(blocks[index + 1], index + 2)}`
                : "at end"
            }
          />
        </div>
      ))}

      {/* The ONE width handle for the whole page — anchored to the frame's right edge.
          Dragging it sets the shared --tlr-col-width above, so every section frame
          recomposes together (John, 2026-06-25). `grabbed` latches so the measure
          effect yields to the author once they take hold. */}
      <WidthHandle
        width={columnWidth}
        band={band}
        onResize={(w) => {
          grabbed.current = true;
          onColumnWidth(w);
        }}
        max={maxWidth}
      />

      {/* The ONE add-panel for the whole stack (John, 2026-07-01). Opened by any `+`, it
          targets that slot's index (addAt). A leaf block creates-and-closes on one click;
          Image and Feed step into a secondary "which one?" pick in the same panel. */}
      <SidePanel
        open={addAt !== null}
        onClose={closePanel}
        // Sentence-style titles — small words stay lowercase ("Image or Gallery", not
        // "Image Or Gallery"), so opt out of the panel-header capitalize (John, 2026-07-10).
        titleTransform="none"
        title={addStep === "root" ? "New Panel" : STEP_TITLES[addStep]}
        scrollKey={addStep}
      >
        {/* Two panes on a sliding track (John, 2026-07-10): the root list and the secondary
            pick. Stepping into Image/Feed slides the root out LEFT while the pick slides in
            from the RIGHT; Back reverses it. Both stay mounted so each slide has content. */}
        <div className="tlr-add-viewport">
          {/* Pane 1 — the root block list. The inactive pane parks off-screen and out of flow
              so only the ACTIVE pane sets the viewport height (no dead space between views). */}
            <div
              className="tlr-add-pane tlr-add-pane--root"
              data-active={addStep === "root"}
              inert={addStep !== "root"}
            >
              <BlockTabs tabs={tabs} active={openTab.id} onSelect={setAddTab} />
              <div id={BLOCK_PANEL_ID} role="tabpanel" aria-labelledby={blockTabId(openTab.id)}>
              <ul className="tlr-add-list">
                {tabChoices(openTab, role).map((choice) => (
                  <li key={choice.type}>
                    <button
                      type="button"
                      className="tlr-add-choice"
                      onClick={() => chooseRoot(choice)}
                    >
                      <span className="tlr-add-choice-label">
                        {choice.label}
                        {choice.secondary ? <Pointer direction="right" className="tlr-add-choice-more" /> : null}
                      </span>
                      <span className="tlr-add-choice-hint">{choice.hint}</span>
                    </button>
                  </li>
                ))}
              </ul>
              </div>
            </div>

            {/* Pane 2 — the secondary pick (image or feed, kept mounted for the back-slide) */}
            <div
              className="tlr-add-pane tlr-add-pane--secondary"
              data-active={addStep !== "root"}
              inert={addStep === "root"}
            >
              <div className="tlr-add-secondary">
                <button type="button" className="tlr-add-back" onClick={() => setAddStep("root")}>
                  <Pointer direction="left" /> Back
                </button>
                {lastSecondary.current === "video" ? (
                  <VideoChoicePane
                    galleriesOnPage={countVideoGalleries(blocks)}
                    onPick={(type) => insertAndClose(makeLeaf(type))}
                  />
                ) : lastSecondary.current === "image" ? (
                  <ul className="tlr-add-list">
                    <li>
                      <button
                        type="button"
                        className="tlr-add-choice"
                        onClick={() => void chooseSingleImage()}
                      >
                        <span className="tlr-add-choice-label">
                          Single image
                          {/* Opens the picker → the branded right arrow, like the root choices. */}
                          <Pointer direction="right" className="tlr-add-choice-more" />
                        </span>
                        <span className="tlr-add-choice-hint">Pick one from the media library.</span>
                      </button>
                    </li>
                    {/* A non-clickable "Galleries" section label — same face/weight as the
                        choice label — opening whitespace above the gallery rows (John, 2026-07-10). */}
                    {galleries.length > 0 ? (
                      <li>
                        <span className="tlr-add-section-label">Galleries</span>
                      </li>
                    ) : null}
                    {/* Each gallery is the GallerySummary primitive (no caret/remove) — this is
                        a contextual PICK, so clicking the row selects that gallery and closes
                        the panel (John, 2026-07-10). Identical language to the Images tab. */}
                    {galleries.map((g) => (
                      <li key={g.name}>
                        <button
                          type="button"
                          className="tlr-add-choice tlr-add-choice--summary"
                          onClick={() =>
                            insertAndClose({ type: "image", gallery_name: g.name, fit: "cover" } as EditableBlock)
                          }
                        >
                          <GallerySummary
                            coverMediaId={g.coverMediaId}
                            title={g.title || g.name}
                            count={g.count}
                            layout={g.layout}
                          />
                        </button>
                      </li>
                    ))}
                    {galleries.length === 0 ? (
                      <li>
                        <p className="tlr-admin-hint">
                          No galleries yet — create one in the Images tab to select here.
                        </p>
                      </li>
                    ) : null}
                  </ul>
                ) : addStep === "panel" ? (
                  /* BACKLOG-0078 — the SAME feed list serves both secondary steps; only the
                     block it inserts differs. A separate pane would be a second list to keep
                     in sync with the first, and they answer the identical question. */
                  feedNames.length === 0 ? (
                    <p className="tlr-admin-hint">
                      No feeds yet — create one in this page's Feeds tab, or in the site-wide
                      Feeds settings, then a panel trigger can open it.
                    </p>
                  ) : (
                    <ul className="tlr-add-list">
                      {feedNames.map((f) => (
                        <li key={f}>
                          <button
                            type="button"
                            className="tlr-add-choice"
                            onClick={() =>
                              /* Defaults mirror the Feed block's panel defaults verbatim
                                 (MediaBlockEditor.setPlacement): the feed's own title when it
                                 has one, else "More". An author lands on labels that already
                                 read, rather than three empty required fields. */
                              insertAndClose({
                                type: "panel",
                                feed_name: f,
                                panel: {
                                  title: feeds.find((b) => b.name === f)?.title || "More",
                                  trigger_label: "Open",
                                  intro: null,
                                },
                              } as unknown as EditableBlock)
                            }
                          >
                            <span className="tlr-add-choice-label">{f}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )
                ) : feedNames.length === 0 ? (
                  <p className="tlr-admin-hint">
                    No feeds yet — create one in this page's Feeds tab, or in the site-wide
                    Feeds settings, then add a Feed block.
                  </p>
                ) : (
                  <ul className="tlr-add-list">
                    {feedNames.map((f) => (
                      <li key={f}>
                        <button
                          type="button"
                          className="tlr-add-choice"
                          onClick={() =>
                            insertAndClose({ type: "media", feed_name: f } as EditableBlock)
                          }
                        >
                          <span className="tlr-add-choice-label">{f}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
        </div>
      </SidePanel>
    </div>
  );
}
