import "./section-editor.scss";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import {
  type ContentKind,
  type Cta,
  type FigureInsert,
  type FigureNode,
  type FloatPlacement,
  type AnyList,
  type NodeAddr,
  type ProseNode,
  type RichInline,
  type SectionBlock,
  type TextEditCaret,
  HEADLINE,
  applyTextEdit,
  contentAddr,
  getList,
  getNode,
  hasImage,
  headline,
  insertCiteRef,
  insertContent,
  isList,
  itemAddr,
  listItem,
  moveContent,
  moveListItem,
  nodeText,
  pruneEmptyOptionals,
  rangeHasMark,
  rangeHref,
  removeContent,
  removeImage,
  removeListItem,
  setCta,
  setListKind,
  setImage,
  setImageCaption,
  setImagePlacement,
  setImageWidth,
  setLink,
  setNode,
  splitNode,
  toggleMark,
} from "../../lib/section/section-model";
import { sectionLineNames } from "../../lib/section/section-line-names";
import type { CellMark } from "../../lib/section/table-block";
import { syncNodeDom } from "./node-dom";
import { NavButton, useImagePicker,
  DeleteButton, Button,
} from "../primitives";
import { useSectionClipboard, type PageSource, type PastedSources } from "./useSectionClipboard";
import { SectionAddCluster } from "./SectionAddCluster";
import { plainText } from "../../lib/heading-registry";
import type { MediaItem } from "../../routes/workbench.$slug";
import {
  type LineSelection,
  domOffsetToChar,
  readLineSelection,
  selectionRect,
  setLineSelection,
} from "./caret";
import { FloatCaption } from "./FloatCaption";
import { FloatControls } from "./FloatControls";
import { SelectionBubble } from "./SelectionBubble";
import { CtaBlockEditor, useListenRow } from "./CtaBlockEditor";
import { COMPOSE_PHONE, COMPOSE_TABLET } from "../../lib/breakpoints";
import { observeRing, placeRing } from "./ring-clearance";

// The composition thresholds (§9), read from the $tlr-compose-* mirror (BACKLOG-0056). The width
// handle drives the editor column across these so the author FEELS the composition (AC-11).
const PHONE_MAX = COMPOSE_PHONE - 1; // 599 —  < 600 → phone: float full-width, centred, no L/R toggle
const TABLET_MAX = COMPOSE_TABLET; // 900 —  600–900 → 400px float; > 900 → desktop (author 400/600)
const REFLOW_INLINE_MAX = 300; // < 300 → float drops to full-width inline
// Exported (BlockStack owns the shared width now): the width state, its narrow stop,
// the band derivation and the handle all live at the page altitude so ONE handle
// drives EVERY section frame together — matching the published page, where every
// section shares the page width (John, 2026-06-25).
export const DEFAULT_COLUMN = 1100; // desktop rest state = the established content column ($tlr-content-max); change both
// Text-only rest state (John, 2026-07-03): a page with NO image in any Section binds to the
// reading measure on the public page ($tlr-measure), so the editor previews at that
// narrower width too. 2026-09-08 (John): the measure is 720px — the same number in the
// browser and here, where it used to be 990 against a public column that varied by
// typeface (558px on johnhiemstra.com). Measured in the browser, not read from CSS.
export const PUBLIC_MEASURE = 720; // = $tlr-measure (taste presets house/compact); change both
// + the card's 20px padding each side (`.tlr-sec-editor`, section-editor.scss) + the 15px
// paragraph padding each side — so the TEXT reads at exactly the public measure. Measured,
// not derived: at 750 the editor paragraph's content box was 678px against the public 720.
export const EDITOR_CHROME = 2 * 20 + 2 * 15;
export const READING_COLUMN = PUBLIC_MEASURE + EDITOR_CHROME;
export const MIN_COLUMN = 350; // 320 content + the 30px paragraph padding, so the CONTENT still fits 320 at the narrow stop (John, 2026-07-04)
// The gutter reserved on EACH side of the centred column for the sequence controls + the
// width rule (John, 2026-06-26): the column can never fill the viewport edge-to-edge, so
// the controls/handle always have room and there is NEVER a horizontal scroll ≥768px. MUST
// stay ≥ the CSS handle offset ($tlr-space-12 = 48px in section-editor.scss) so the rule
// is always on-screen at the max column width.
export const GUTTER_RESERVE = 64;
// The controls-tab reveal waits out the paragraph padding-breathe before re-measuring its
// position, so it never fades in at a stale spot. Keep this ≥ the SCSS $tlr-motion-fast (120ms,
// the `padding` transition on p.tlr-sec-line-text) — a small buffer past it (John, 2026-07-04).
const TAB_REVEAL_DELAY_MS = 130;
// How far the active PROSE line's selection ring sits outside the text — the `inset: -5px` on
// .tlr-sec-line-text[data-active]::after. The controls tab connects to that ring, not to the
// text, so the measurement subtracts it. A cta editor draws its own border and subtracts nothing.
const RING_INSET_PX = 5;

// SectionEditor — the in-place structured composition (ADR-0024 C-pivot, AC-2..AC-14).
//
// THE C MODEL: a Section is a bounded, named-field composition — one born-occupied
// headline (h2), an optional subheading (h3), an ordered paragraphs list, and one
// optional floated image. Every element renders SIMULTANEOUSLY at its published
// weight, all directly editable in place (AC-7 — "kill the box"): the surface IS the
// published article. Structure is added by the foot offers (+Subheading/+Paragraph/+List/
// +Image/+CTA), the single-slot ones DISAPPEARING as slots fill (AC-3). The left spine
// carries per-element controls and the active-element caret tick (no boxing focus ring).
//
// THE AIRTIGHTNESS (preserved from ADR-0022): each element is a SEPARATE
// contentEditable that PROJECTS one node's runs; the browser's editing is intercepted
// on the way in (native `beforeinput` — React's synthetic onBeforeInput never fires
// for it, Jen's BLOCKS-03 root cause), turned into a pure model command, and the tree
// re-renders. We never read contentEditable HTML back as content, so the surface
// cannot produce a node/mark/attribute outside the closed vocabulary. Paste is the one
// bulk path → sanitizePaste → applyPaste, which maps to PARAGRAPHS ONLY (AC-10).

const ALL_OFFERS: readonly ContentKind[] = ["h3", "p", "ul", "cta"];
interface SectionEditorProps {
  /** The Section being edited. */
  block: SectionBlock;
  /** Emit the new tree on every edit (the caller commits it into the block stack). */
  onChange: (block: SectionBlock, sources?: PastedSources) => void; // 0452: sources a paste brings
  /** The §9 composition band, supplied by the BlockStack from the ONE shared width
   *  handle. It's applied here as `data-band` (driving the JS float composition) and
   *  gates the float controls; the column WIDTH itself inherits via --tlr-col-width
   *  from the block-stack frame, so it is not passed per-section. */
  band: FloatBand;
  /** The media library to insert the float from (a reference, never bytes — AC-6). */
  allImages?: MediaItem[];
  /** BLOCKS-10: the page's citations (from the first Citations block), so a paragraph can
   *  insert an inline `[n]` reference at the caret. Empty (or absent) → no Cite control. */
  citations?: PageSource[];
  adoptsSources?: boolean; // 0452: a paste may add sources to the page (a top-level Section only)
  /** True when ANY Section on this page carries an image — the same condition that opens
   *  the page's own column past the reading measure (BlockStack's `hasImageSection`). The
   *  "keep narrow" toggle (John, 2026-08-14) is only offered when it would do something:
   *  a has-image Section on a page that never opened wide has nothing to opt out of. */
  pageIsWide?: boolean;
  /** `"prose"` — the CONTENT machinery alone (v0.9.83, John 2026-09-20): no headline entry,
   *  no image or float, no "+ Image". The same entries, caret, spine controls and selection
   *  bubble edit a bare `SectionContentNode[]` — the ecom Sellable tab's pitch, which is
   *  fold copy with no heading of its own. The caller hands a synthetic Section whose
   *  `headline` is empty and `image` null, and reads `content` back from `onChange`. */
  variant?: "section" | "prose";
  /** Foot offers (0340): default all; a callout body p + ul; a table cell none (no rail, no Enter). */
  offers?: readonly ContentKind[];
  /** BACKLOG-0376 — a table cell: the selection bubble also offers Label (the cell-only mark). */
  cellMarks?: boolean;
  /** The section's 1-based position in the stack (BACKLOG-0157) — the fallback identity in
   *  every control's accessible name while the headline is empty. */
  ordinal?: number;
}

// One editable entry in render order: its address, a stable string key (for the DOM
// ref map + data-addr), the projected node, the semantic tag, and the prompt text.
interface Entry {
  addr: NodeAddr;
  key: string;
  node: ProseNode;
  tag: "h2" | "h3" | "p" | "li";
  placeholder: string;
  ariaLabel: string;
}

// Serialize / parse a NodeAddr to the compact key used in data-addr + the ref map.
// "h" = headline; "cN" = content[N] (an h3 or p — the kind comes from the node itself);
// "cN.iM" = item M of the list at content[N]. The key is a pure function of the address in
// both directions, so the DOM attribute IS the address — nothing else has to stay in step.
function addrKey(a: NodeAddr): string {
  if (a.kind === "headline") return "h";
  return a.kind === "content" ? `c${a.index}` : `c${a.index}.i${a.item}`;
}
function parseAddr(key: string): NodeAddr {
  if (key === "h") return HEADLINE;
  const dot = key.indexOf(".i");
  if (dot === -1) return contentAddr(Number(key.slice(1)));
  return itemAddr(Number(key.slice(1, dot)), Number(key.slice(dot + 2)));
}

export type FloatBand = "inline" | "phone" | "tablet" | "desktop";
export function bandForWidth(columnWidth: number): FloatBand {
  if (columnWidth < REFLOW_INLINE_MAX) return "inline"; // < 300 → full-width inline
  if (columnWidth < PHONE_MAX + 1) return "phone"; // < 600 → full-width 400, centred
  if (columnWidth <= TABLET_MAX) return "tablet"; // 600–900 → 400
  return "desktop"; // > 900 → author 400/600
}

// The §9 band name shown in the preview-size readout (AC-11) — one vocabulary. Exported
// so the Content tab's mode row can render the readout (it lives there now, not on the
// handle — John, 2026-06-26).
export const BAND_LABEL: Record<FloatBand, string> = {
  inline: "Phone (stacked)",
  phone: "Phone",
  tablet: "Tablet",
  desktop: "Desktop",
};

// The two node kinds carrying the RICH run vocabulary (marks + href + cite atoms): a
// paragraph and a list item. A heading (h2/h3) is text-only. ONE predicate, read by every
// gate that asks "may this node be formatted?" — the bubble, ⌘B/⌘I/⌘K, and the cite path —
// so the answer cannot drift between them (it did once already: `!== "p"` meant "heading"
// until `li` joined the union).
function isRichNode(node: ProseNode): boolean {
  return node.type === "p" || node.type === "li";
}

export function SectionEditor({
  block,
  onChange,
  band,
  allImages = [],
  citations = [], adoptsSources = false,
  pageIsWide = false,
  variant = "section",
  offers = ALL_OFFERS,
  cellMarks = false,
  ordinal,
}: SectionEditorProps) {
  const listen = useListenRow(ordinal); // BACKLOG-0310: this Section is the page's listen row
  const prose = variant === "prose";
  // THE SECTION'S IDENTITY IN EVERY NAME (BACKLOG-0157). A page with three sections exposed
  // three controls called "Section headline" and nothing in the accessibility tree told
  // them apart — an AT user heard one name three times, and a locator's only cure was
  // position, which PQ-10 forbids and a reorder breaks. The identity is the headline's own
  // text while it has one (read from the same `block` the entry renders, so typing keeps it
  // in step), else the ordinal the stack supplies. Visible text is unchanged.
  const headlineText = plainText(block.headline?.inlines as { text: string }[] | undefined).trim();
  const identity =
    headlineText || (ordinal != null ? `Section ${ordinal}` : "");
  const named = (base: string) => (identity ? `${base} — ${identity}` : base);
  const rootRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);

  // Build the editable entries: headline, then the ordered content list (h3/p
  // interspersed). The float renders before the content in the column so it wraps.
  const entries: Entry[] = [];
  if (!prose) {
    entries.push({
      addr: HEADLINE,
      key: "h",
      node: block.headline ?? headline([]),
      tag: "h2",
      placeholder: "Headline",
      ariaLabel: ordinal != null && !headlineText ? `Section ${ordinal} headline` : named("Section headline"),
    });
  }
  // Prose entries (headline + h3/p + every list ITEM) drive the contentEditable machinery +
  // caret sync. A cta is NOT prose — it is skipped here and rendered by CtaBlockEditor; a
  // LIST is not prose either, but each of its items is, so a list contributes one entry per
  // bullet. `entryByKey` lets the render look up an entry by address key (cta gaps and all).
  const entryByKey = new Map<string, Entry>();
  const addEntry = (entry: Entry) => {
    entries.push(entry);
    entryByKey.set(entry.key, entry);
  };
  // WHICH LINE, not only which section (BACKLOG-0252) — see lib/section/section-line-names.
  const content = block.content ?? [];
  const lineNames = sectionLineNames(content);
  const lineName = (key: string, fallback: string) => named(lineNames.get(key) ?? fallback);
  content.forEach((n, i) => {
    if (n.type === "cta") return;
    if (isList(n)) {
      (n.items ?? []).forEach((it, j) => {
        addEntry({
          addr: itemAddr(i, j),
          key: `c${i}.i${j}`,
          node: it,
          tag: "li",
          placeholder: "List item",
          ariaLabel: lineName(`c${i}.i${j}`, "List item"),
        });
      });
      return;
    }
    const isSub = n.type === "h3";
    addEntry({
      addr: contentAddr(i),
      key: `c${i}`,
      node: n,
      tag: isSub ? "h3" : "p",
      placeholder: isSub ? "Subheading" : "Write…",
      ariaLabel: lineName(`c${i}`, isSub ? "Section subheading" : "Section paragraph"),
    });
  });

  // ── Float state ───────────────────────────────────────────────────────────────
  // The composition band now arrives from the BlockStack (the ONE shared width handle);
  // these visibility flags still derive from it locally. The column WIDTH is no longer
  // owned here — it inherits via --tlr-col-width from the block-stack frame.
  const [selectedImage, setSelectedImage] = useState(false);
  // The shared image picker — the +Image control opens it (Select existing / Upload),
  // replacing the old in-flow FloatInsert form (John, 2026-07-08).
  const pickImage = useImagePicker();
  // BLOCKS-10: the inline-citation insert menu (open state), driven from the active
  // paragraph's spine controls. Picking a source splices a `[n]` atom at the caret.
  const floatControlsVisible = band === "desktop" || band === "tablet";
  const widthChoiceVisible = band === "desktop";

  // The element refs by addr-key, so we can restore the caret after a model edit.
  const lineRefs = useRef<Map<string, HTMLElement | null>>(new Map());
  const setLineRef = useCallback((key: string, el: HTMLElement | null) => {
    if (el) lineRefs.current.set(key, el);
    else lineRefs.current.delete(key);
  }, []);

  // A cta is NOT prose — it has no ref in lineRefs (nothing syncs its DOM, nothing places a
  // caret in it), so it gets its own map. Kept separate deliberately: lineRefs is read by the
  // caret + selection-bubble paths, which would misread a form as a text line.
  const ctaRefs = useRef<Map<string, HTMLElement | null>>(new Map());
  const setCtaRef = useCallback((key: string, el: HTMLElement | null) => {
    if (el) ctaRefs.current.set(key, el);
    else ctaRefs.current.delete(key);
  }, []);

  // The active element (which element the caret is in) — drives the spine + bubble.
  const [activeKey, setActiveKey] = useState("h");
  // Whether focus is currently INSIDE this Section. The active decoration (the selection ring,
  // the controls tab, the paragraph's editing padding) only shows while focused — clicking out
  // clears it (John, 2026-07-04). Separate from activeKey (which the caret logic still needs).
  const [focused, setFocused] = useState(false);
  // The controls tab only REVEALS once its position has settled. The paragraph's padding-breathe
  // is a CSS transition, which does NOT re-run React's measurement — so on an element switch the
  // tab would paint at the pre-animation (stale) --tlr-active-top and visibly jump when the next
  // render re-measured. Instead: hide it on every switch, re-measure after the animation settles,
  // then fade it in (John, 2026-07-04).
  const [tabReady, setTabReady] = useState(false);
  // A pending caret to restore after the next render (set by commands).
  const pendingCaret = useRef<{ addr: NodeAddr; offset: number } | null>(null);

  // The selection-bubble state: a cross-run selection within ONE element.
  const [bubble, setBubble] = useState<{
    addr: NodeAddr;
    sel: LineSelection;
    rect: DOMRect;
    bold: boolean;
    italic: boolean;
    label: boolean;
    href: string | null;
    linkOpen: boolean;
    citeOpen: boolean;
  } | null>(null);

  // Place the per-element controls tab on the active element's VISUAL box (John, 2026-07-27).
  //
  // The tab connects to a box, and the two kinds of active element draw that box differently:
  // a prose line is ringed by an `::after` sitting RING_INSET_PX *outside* the element, while a
  // cta editor IS its own bordered box. Measuring the element and normalising to its visual box
  // means one rule serves both — the tab lands on whatever is active, rather than on an
  // assumption about the column's padding.
  //
  // Before this, only prose was in the ref map, so focusing a cta left --tlr-active-top at its
  // previous value: the tab stayed wherever the last paragraph had been, connected to nothing.
  const placeControlsTab = useCallback(() => {
    const activeEl = lineRefs.current.get(activeKey) ?? ctaRefs.current.get(activeKey);
    const root = rootRef.current;
    if (!activeEl || !root) return;
    const el = activeEl.getBoundingClientRect();
    const shell = root.getBoundingClientRect();
    const { inset, cut } = placeRing(activeEl, root, RING_INSET_PX);
    root.style.setProperty("--tlr-active-top", `${Math.round(el.top - shell.top - inset)}px`);
    root.style.setProperty("--tlr-active-left", `${Math.round(el.left - shell.left - inset) + cut}px`);
  }, [activeKey]);

  // Commit a whole already-built block + caret (the applyTextEdit / structural path).
  const commitBlock = useCallback(
    (nextBlock: SectionBlock, caret: TextEditCaret, sources?: PastedSources) => {
      pendingCaret.current = caret;
      onChange(nextBlock, sources);
    },
    [onChange],
  );

  // ── Sync each element's DOM from the model, restore caret, place the spine tick ──
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs after EVERY render by design (the DOM is synced from the model each commit); setActiveKey only fires while pendingCaret is set, and this effect clears it, so it cannot chain
  useLayoutEffect(() => {
    for (const entry of entries) {
      const el = lineRefs.current.get(entry.key);
      if (el) syncNodeDom(el, entry.node);
    }
    const pc = pendingCaret.current;
    if (pc) {
      const el = lineRefs.current.get(addrKey(pc.addr));
      if (el) {
        el.focus();
        setLineSelection(el, pc.offset, pc.offset);
        setActiveKey(addrKey(pc.addr));
      }
      pendingCaret.current = null;
    }
    // Position the spine's per-element controls at the active element.
    placeControlsTab();
    // BACKLOG-0258: re-derive the bubble from the DOM selection as it stands after this commit.
    refreshBubble();
  });

  // Reveal the controls tab only AFTER the active element's position has settled. On every
  // element switch (or focus in), hide the tab, wait past the padding-breathe transition, then
  // re-measure --tlr-active-top from the settled DOM and fade the tab in. This kills the
  // stale-position jump (a CSS transition doesn't re-run the layout effect above) — John, 2026-07-04.
  useEffect(() => {
    // Every CONTENT element reveals the tab — including a list ITEM, whose controls act on
    // its list. Written as "not the headline" rather than "== content": the headline is the
    // one element that genuinely has no controls (it is permanent), so that is the real
    // condition. Testing for `content` was the same thing until `item` existed, and then it
    // silently meant "no controls in a list" — the caret sat in a bullet with the rail
    // rendered at opacity 0. Nothing failed; the controls were simply never there.
    if (!focused || parseAddr(activeKey).kind === "headline") {
      setTabReady(false);
      return;
    }
    setTabReady(false);
    // ~130ms clears the 120ms padding-breathe ($tlr-motion-fast) so the measurement is final.
    const t = setTimeout(() => {
      placeControlsTab();
      setTabReady(true);
    }, TAB_REVEAL_DELAY_MS);
    return () => clearTimeout(t);
  }, [activeKey, focused, placeControlsTab]);
  useEffect(() => (focused ? observeRing(rootRef.current, placeControlsTab) : undefined), [activeKey, focused, block.image, placeControlsTab]); // 0348: ring/tab follow a figure or line that moves without a render

  // ── Read the live selection and (re)compute the bubble ────────────────────────
  // BACKLOG-0258: the bubble is DERIVED from the DOM selection, and it must agree with it
  // whenever the selection changes AND after every commit. It used to be recomputed only by a
  // `selectionchange` listener re-attached in a passive effect each time `block`/`activeKey`
  // changed (every keystroke). On a heavy page a keyboard selection made straight after typing
  // (Home → Shift+End) could be read by a listener still closed over the previous state, which
  // returned early, and nothing re-read it: the text sat selected with no bubble. The handler
  // now reads the latest state through refs (one stable listener), and the post-commit layout
  // effect below re-derives the bubble too, so the order of events no longer decides it.
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;
  const blockRef = useRef(block);
  blockRef.current = block;
  const refreshBubble = useCallback(() => {
    const activeKey = activeKeyRef.current;
    const block = blockRef.current;
    const el = lineRefs.current.get(activeKey);
    if (!el) {
      setBubble((b) => (b === null ? b : null));
      return;
    }
    // AC-6: inline formatting (Bold · Italic · Link · Cite) lives ONLY where the rich run
    // vocabulary does — a paragraph or a LIST ITEM. A selection in the headline (h2) or a
    // subheading (h3) shows NO bubble at all: headings are pure navigational text (Pete's
    // PlainInline edge). We gate on the active node's KIND BEFORE reading the selection, so
    // an h2/h3 selection never even computes a bubble.
    const addr = parseAddr(activeKey);
    const node = getNode(block, addr);
    if (!node || !isRichNode(node)) {
      setBubble((b) => (b === null ? b : null));
      return;
    }
    const sel = readLineSelection(el);
    if (!sel || sel.collapsed) {
      // Keep the bubble alive while the Link field OR the Cite picker is open (operating
      // them collapses the DOM selection, but the bubble owns the range it will act on).
      setBubble((b) => (b?.linkOpen || b?.citeOpen ? b : null));
      return;
    }
    const rect = selectionRect();
    if (!rect) return;
    const next = {
      addr,
      sel,
      rect,
      bold: rangeHasMark(node, sel.start, sel.end, "strong"),
      italic: rangeHasMark(node, sel.start, sel.end, "em"),
      label: rangeHasMark(node, sel.start, sel.end, "label"),
      href: rangeHref(node, sel.start, sel.end),
      linkOpen: false,
      citeOpen: false,
    };
    // Re-derived after every commit as well as on selectionchange, so an unchanged selection
    // must not produce a new state object (that would re-render, re-run the layout effect, and
    // loop). The SAME selection also keeps an open Link field / Cite picker open (it owns the
    // range it acts on); a DIFFERENT selection resets them, exactly as before.
    setBubble((b) =>
      b &&
      addrKey(b.addr) === addrKey(next.addr) &&
      b.sel.start === next.sel.start &&
      b.sel.end === next.sel.end &&
      b.bold === next.bold &&
      b.italic === next.italic &&
      b.label === next.label &&
      b.href === next.href &&
      Math.round(b.rect.top) === Math.round(next.rect.top) &&
      Math.round(b.rect.left) === Math.round(next.rect.left) &&
      Math.round(b.rect.width) === Math.round(next.rect.width)
        ? b
        : next,
    );
  }, []);

  useEffect(() => {
    document.addEventListener("selectionchange", refreshBubble);
    return () => document.removeEventListener("selectionchange", refreshBubble);
  }, [refreshBubble]);

  // ── Structural commands — the content list (insert at the active position) ─────
  // "Insert where the controls are": a +Subheading/+Paragraph drops in AFTER the active
  // content node (or appends when the headline is active). Both h3 and p use this path.
  function activeInsertIndex(): number {
    const a = parseAddr(activeKey);
    // An item address inserts after ITS LIST, not inside it — "+ Paragraph" with the caret
    // in a bullet means a paragraph after the list, which is the only thing it could mean
    // (a `p` cannot live between two `li`).
    if (a.kind === "item") return a.index + 1;
    return a.kind === "content" ? a.index + 1 : (block.content ?? []).length;
  }
  function addContent(kind: ContentKind) {
    const { block: next, index } = insertContent(block, kind, activeInsertIndex());
    // A cta has no caret (it's a form) — just make it the active node so the spine shows
    // its reorder/remove; prose nodes drop the caret in at offset 0 as before. A list is a
    // container, so the caret goes into the bullet it was born with, not onto the list.
    if (kind === "cta") {
      onChange(next);
      setActiveKey(`c${index}`);
    } else if (kind === "ul") {
      commitBlock(next, { addr: itemAddr(index, 0), offset: 0 });
    } else {
      commitBlock(next, { addr: contentAddr(index), offset: 0 });
    }
  }
  // The address the caret can actually LAND on for a content position. A list has no
  // editable element of its own — its text lives in its bullets — so it resolves to its
  // first bullet. Without this the caret would be restored to an address with no DOM
  // element behind it after a move/remove, and focus would silently vanish.
  function caretAddrFor(b: SectionBlock, index: number): NodeAddr {
    const n = (b.content ?? [])[index];
    return isList(n) ? itemAddr(index, 0) : contentAddr(index);
  }
  function removeNode(index: number) {
    const next = removeContent(block, index);
    // Move the caret to the previous content node (or the headline) so focus isn't lost.
    // In prose there is no headline to fall back to: land on whatever is now first, or
    // nowhere when the last node went.
    const target: NodeAddr | null =
      index > 0
        ? caretAddrFor(next, index - 1)
        : prose
          ? (next.content ?? []).length > 0
            ? caretAddrFor(next, 0)
            : null
          : HEADLINE;
    pendingCaret.current = target
      ? { addr: target, offset: nodeText(getNode(next, target) ?? headline([])).length }
      : null;
    onChange(next);
  }
  function moveNodeBy(index: number, dir: "up" | "down") {
    const next = moveContent(block, index, dir);
    const to = dir === "up" ? index - 1 : index + 1;
    pendingCaret.current = { addr: caretAddrFor(next, to), offset: 0 };
    onChange(next);
  }

  // ── Image commands (the single float slot — reuses BLOCKS-04 FloatControls) ────
  function commitImageInsert(input: FigureInsert) {
    const { block: next, result } = setImage(block, input);
    if (!result.ok) return; // the picker already gates this (alt required)
    setSelectedImage(true);
    onChange(next);
  }
  function applyImagePlacement(placement: FloatPlacement) {
    onChange(setImagePlacement(block, placement));
  }
  function applyImageRemove() {
    setSelectedImage(false);
    onChange(removeImage(block));
  }

  // ── Mark / link commands (AC-9) ───────────────────────────────────────────────
  // ONE command for both marks — Bold and Italic differ only in which mark they name, and
  // everything around them (read the node, toggle over the range, re-select so the range
  // the author formatted stays selected and the pressed state updates) is identical.
  function applyMark(mark: CellMark) {
    if (!bubble) return;
    const node = getNode(block, bubble.addr);
    if (!node) return;
    const next = toggleMark(node, bubble.sel.start, bubble.sel.end, mark);
    onChange(setNode(block, bubble.addr, next));
    requestAnimationFrame(() => {
      const el = lineRefs.current.get(addrKey(bubble.addr));
      if (el) {
        setLineSelection(el, bubble.sel.start, bubble.sel.end);
        refreshBubble();
      }
    });
  }
  function openLink() {
    setBubble((b) => (b ? { ...b, linkOpen: true } : b));
  }
  function commitLink(href: string | null) {
    if (!bubble) return;
    const node = getNode(block, bubble.addr);
    if (!node) return;
    const next = setLink(node, bubble.sel.start, bubble.sel.end, href);
    onChange(setNode(block, bubble.addr, next));
    const { addr, sel } = bubble;
    setBubble(null);
    requestAnimationFrame(() => {
      const el = lineRefs.current.get(addrKey(addr));
      if (el) {
        el.focus();
        setLineSelection(el, sel.start, sel.end);
        refreshBubble();
      }
    });
  }
  function cancelLink() {
    const restore = bubble;
    setBubble((b) => (b ? { ...b, linkOpen: false } : b));
    if (restore) {
      requestAnimationFrame(() => {
        const el = lineRefs.current.get(addrKey(restore.addr));
        if (el) {
          el.focus();
          setLineSelection(el, restore.sel.start, restore.sel.end);
        }
      });
    }
  }

  // ── Cite command (BLOCKS-10 · John 2026-07-02) — the bubble's third control ────
  // Cite opens the citation picker in the bubble; picking one splices ONE `[n]` atom AFTER
  // the selected words (bubble.sel.end) and restores the caret just past the atom (offset +
  // 1 — the atom is exactly one offset). Only a paragraph can cite (guarded by insertCiteRef
  // + the bubble only computing on paragraphs).
  function openCite() {
    setBubble((b) => (b ? { ...b, citeOpen: true } : b));
  }
  function pickCite(cid: string) {
    if (!bubble) return;
    const node = getNode(block, bubble.addr);
    if (!node || !isRichNode(node)) return;
    const at = bubble.sel.end;
    const next = insertCiteRef(node, at, cid);
    const { addr } = bubble;
    setBubble(null);
    commitBlock(setNode(block, addr, next), { addr, offset: at + 1 });
  }
  function cancelCite() {
    setBubble((b) => (b ? { ...b, citeOpen: false } : b));
  }

  // ── Keyboard (AC-13) — bold/link/Esc, and Enter = new paragraph ───────────────
  function onKeyDown(e: React.KeyboardEvent, addr: NodeAddr) {
    const mod = e.metaKey || e.ctrlKey;
    // AC-6: Bold/Italic/Link belong to the rich nodes (a paragraph or a list item). With
    // the caret in a heading (h2/h3) ⌘B/⌘I/⌘K are NO-OPS — we still preventDefault so the
    // browser's native bold/italic/link can't fire (the beforeinput edge also refuses
    // `formatBold`/`formatItalic`), but no mark/link command runs. The no-bubble gate
    // already makes them inert in headings; this is the explicit, in-code statement of the
    // constraint (defense-in-depth).
    const node = getNode(block, addr);
    const rich = !!node && isRichNode(node);
    if (mod && !e.altKey && (e.key === "b" || e.key === "B")) {
      e.preventDefault();
      if (rich && bubble && !bubble.linkOpen) applyMark("strong");
      return;
    }
    if (mod && !e.altKey && (e.key === "i" || e.key === "I")) {
      e.preventDefault();
      if (rich && bubble && !bubble.linkOpen) applyMark("em");
      return;
    }
    if (mod && !e.altKey && (e.key === "k" || e.key === "K")) {
      e.preventDefault();
      if (rich && bubble && !bubble.linkOpen) openLink();
      return;
    }
    // Backspace at the START of a bullet joins it to the one above — the standard way out
    // of a list item, and the only way to remove a NON-empty bullet without emptying it by
    // hand. `applyTextEdit` cannot do this: it edits within ONE node and reports no-op at
    // offset 0 (node merging is deliberately out of its scope), so the merge is composed
    // here from two model commands. At the FIRST bullet there is nothing above to join, so
    // it falls through and the browser's own no-op stands.
    if (e.key === "Backspace" && addr.kind === "item" && addr.item > 0) {
      const el = lineRefs.current.get(addrKey(addr));
      const sel = el ? readLineSelection(el) : null;
      if (sel && sel.collapsed && sel.start === 0) {
        e.preventDefault();
        const prev = itemAddr(addr.index, addr.item - 1);
        const prevNode = getNode(block, prev);
        const here = getNode(block, addr);
        if (!prevNode || !here) return;
        const at = nodeText(prevNode).length;
        const joined = listItem([
          ...((prevNode.inlines ?? []) as RichInline[]),
          ...((here.inlines ?? []) as RichInline[]),
        ]);
        const merged = setNode(block, prev, joined);
        commitBlock(removeListItem(merged, addr.index, addr.item), { addr: prev, offset: at });
        return;
      }
    }
    if (e.key === "Escape") {
      if (bubble) {
        e.preventDefault();
        setBubble(null);
      }
      return;
    }
    // A no-offers surface (a table cell, 0340) is ONE run list: Enter would split it and lose the caret.
    if (e.key === "Enter" && offers.length === 0) {
      e.preventDefault();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      // Enter ALWAYS yields a paragraph (AC-5) — splitting the headline/subheading
      // caps the heading and starts the body; it can never mint a 2nd heading.
      e.preventDefault();
      const el = lineRefs.current.get(addrKey(addr));
      const node = getNode(block, addr);
      const at = el ? readLineSelection(el)?.start ?? nodeText(node ?? headline([])).length : 0;
      const { block: next, caret } = splitNode(block, addr, at);
      commitBlock(next, caret);
      return;
    }
  }

  // ── Typed input → model (AC-9: text is data, never markup) ────────────────────
  const handleBeforeInput = useCallback(
    (ev: InputEvent, addr: NodeAddr, el: HTMLElement) => {
      let kind: "insert" | "deleteBackward" | "deleteForward" | null = null;
      let text = "";
      if (ev.inputType === "insertText" || ev.inputType === "insertCompositionText") {
        kind = "insert";
        text = ev.data ?? "";
      } else if (ev.inputType === "deleteContentBackward") {
        kind = "deleteBackward";
      } else if (ev.inputType === "deleteContentForward") {
        kind = "deleteForward";
      }

      if (kind === null) {
        // Any other inputType (formatBold, insertFromDrop, the native bold/italic
        // shortcuts, …) is REFUSED — the only formatting is the bubble, the only insert
        // is typing/paste. The no-escape-hatch guarantee at the input edge (AC-9).
        ev.preventDefault();
        return;
      }

      let start: number;
      let end: number;
      const ranges = ev.getTargetRanges?.() ?? [];
      if (ranges.length > 0) {
        const r = ranges[0];
        const a = domOffsetToChar(el, r.startContainer, r.startOffset);
        const b = domOffsetToChar(el, r.endContainer, r.endOffset);
        start = Math.min(a, b);
        end = Math.max(a, b);
      } else {
        const sel = readLineSelection(el);
        if (!sel) {
          ev.preventDefault();
          return;
        }
        start = sel.start;
        end = sel.end;
      }

      ev.preventDefault();
      const result = applyTextEdit(block, addr, start, end, kind, text);
      if (!result.changed) return; // no-op (e.g. Backspace at node start)
      commitBlock(result.block, result.caret);
    },
    [block, commitBlock],
  );

  // Bind the native `beforeinput` once on the editor container and delegate to the
  // element the event targeted (keyed by data-addr). `handleBeforeInput` is in the dep
  // array so the listener always closes over the current block (no stale writes).
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onNativeBeforeInput = (ev: Event) => {
      const ie = ev as InputEvent;
      const target = ie.target as HTMLElement | null;
      const el = target?.closest?.(".tlr-sec-line-text") as HTMLElement | null;
      if (!el || !root.contains(el)) return;
      const key = el.getAttribute("data-addr");
      if (key == null) return;
      handleBeforeInput(ie, parseAddr(key), el);
    };
    root.addEventListener("beforeinput", onNativeBeforeInput);
    return () => root.removeEventListener("beforeinput", onNativeBeforeInput);
  }, [handleBeforeInput]);

  // ── Clipboard (0452): copy/cut carry markers and their sources; paste → the gate, else sanitizePaste
  const clip = useSectionClipboard({ block, entries, lineRefs, commit: commitBlock, sources: citations, adoptsSources });

  // ── Dissolve-on-blur (AC-4 / C-5 rule 5): empty optionals don't persist ───────
  // When focus leaves the whole Section (not when moving between its own elements),
  // prune empty subheading/paragraphs. The required headline never dissolves. Guarded
  // so it never fires while the bubble/link field has focus (that focus move is ours).
  function onSectionBlur(e: React.FocusEvent) {
    const next = e.relatedTarget as Node | null;
    if (next && rootRef.current?.contains(next)) return; // moving within the Section
    if (bubble) return; // the bubble owns the transient focus
    setFocused(false); // focus left the Section → clear the active decoration
    const pruned = pruneEmptyOptionals(block);
    if (pruned !== block) onChange(pruned);
  }

  function renderEditable(entry: Entry) {
    const Tag = entry.tag;
    const empty = nodeText(entry.node).length === 0;
    const active = entry.key === activeKey;
    return (
      <Tag
        key={entry.key}
        ref={(el: HTMLElement | null) => setLineRef(entry.key, el)}
        className="tlr-sec-line-text"
        data-addr={entry.key}
        data-active={(active && focused) || undefined}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline={false}
        aria-label={entry.ariaLabel}
        data-empty={empty || undefined}
        data-placeholder={entry.placeholder}
        onFocus={() => {
          setActiveKey(entry.key);
          setFocused(true);
        }}
        onKeyDown={(e: React.KeyboardEvent) => onKeyDown(e, entry.addr)}
        onPaste={(e: React.ClipboardEvent) => clip.onPaste(e, entry.addr)}
        onCopy={clip.onCopy} onCut={clip.onCut}
      />
    );
  }

  const activeAddr = parseAddr(activeKey);
  const contentCount = (block.content ?? []).length;
  const activeNode = getNode(block, activeAddr);

  // RAIL SCOPE (2026-09-10, John + Jony). When the caret is in a bullet there are two things
  // an author may want to move — the bullet, or the list it sits in — and the rail used to
  // silently mean the list. It showed no scope at all (activeKindLabel was an aria-label and
  // nothing else), which is exactly why that was ambiguous.
  //
  // Jony's ruling: keep BOTH capabilities, but ONE SCOPE AT A TIME, and make the scope
  // visible. A second pair of arrows on the rail would have asked the author to decode a
  // doubled chevron as "the container" — a convention nobody knows, and a fifth control on a
  // rail this file already argued against widening.
  //
  // So: the scope is shown as a word, and the word is the switch. Defaults to "item", because
  // rearranging bullets is the gesture reached for constantly and moving a whole list past a
  // paragraph is the rare one.
  const [railScope, setRailScope] = useState<"item" | "list">("item");
  // Reset on every element change: scope is a property of the current selection, not a mode
  // the editor remembers. Carrying "list" to the next bullet the author clicks would make the
  // arrows act on something they did not ask about.
  useEffect(() => {
    setRailScope("item");
  }, [activeKey]);
  // The spine acts on the CONTENT node — so an item address resolves to its list. Every
  // content node reorders and removes the same way, and a list is one body unit: moving it
  // moves its bullets with it, removing it removes the list. (Removing a single bullet is a
  // text gesture — Backspace at its start — not a fifth control on the rail.)
  const activeContentIndex =
    activeAddr.kind === "headline" ? null : activeAddr.index;
  const activeContentNode =
    activeContentIndex == null ? undefined : (block.content ?? [])[activeContentIndex];
  // In a bullet, and only then, is there a second scope to choose. Everywhere else the rail
  // has exactly one meaning and shows no switch.
  const inListItem = activeAddr.kind === "item" && isList(activeContentNode);
  const activeItemIndex = activeAddr.kind === "item" ? activeAddr.item : null;
  const activeListCount = isList(activeContentNode) ? (activeContentNode.items ?? []).length : 0;
  // The scope actually in force. Outside a list the switch does not exist, so a stale "list"
  // from a previous selection can never leak into a paragraph's rail.
  const scope: "item" | "list" = inListItem ? railScope : "list";

  const activeIsCta = activeContentNode?.type === "cta";
  const activeKindLabel = activeIsCta
    ? "button"
    : isList(activeContentNode)
      ? "list"
      : activeNode?.type === "h3"
        ? "subheading"
        : "paragraph";

  // ── The rail's four derived values: what it says, where it stops, what it does ──
  //
  // One place, so the label on a button and the action behind it can never disagree about
  // scope — which is the failure this whole change is fixing, one level up.
  const railLabel = scope === "item" && inListItem ? "list item" : activeKindLabel;
  const railAtStart =
    scope === "item" && inListItem ? activeItemIndex === 0 : activeContentIndex === 0;
  const railAtEnd =
    scope === "item" && inListItem
      ? activeItemIndex != null && activeItemIndex >= activeListCount - 1
      : activeContentIndex != null && activeContentIndex >= contentCount - 1;

  function railMove(index: number, dir: "up" | "down") {
    if (scope === "item" && inListItem && activeItemIndex != null) {
      const to = dir === "up" ? activeItemIndex - 1 : activeItemIndex + 1;
      const next = moveListItem(block, index, activeItemIndex, dir);
      // Follow the bullet the author just moved, at offset 0 — the same posture moveNodeBy
      // takes for a content node, so the caret never lands on the node that was displaced.
      pendingCaret.current = { addr: itemAddr(index, to), offset: 0 };
      onChange(next);
      return;
    }
    moveNodeBy(index, dir);
  }

  function railRemove(index: number) {
    if (scope === "item" && inListItem && activeItemIndex != null) {
      const next = removeListItem(block, index, activeItemIndex);
      // removeListItem dissolves the LIST when its last item goes, so the caret target
      // depends on what survived rather than on arithmetic over the old shape.
      const stillAList = getList(next, index) !== undefined;
      const target: NodeAddr | null = stillAList
        ? itemAddr(index, Math.max(0, activeItemIndex - 1))
        : index > 0
          ? caretAddrFor(next, index - 1)
          : prose
            ? (next.content ?? []).length > 0
              ? caretAddrFor(next, 0)
              : null
            : HEADLINE;
      const node = target ? getNode(next, target) : null;
      pendingCaret.current = target
        ? { addr: target, offset: nodeText(node ?? headline([])).length }
        : null;
      onChange(next);
      return;
    }
    removeNode(index);
  }

  return (
    <div
      ref={rootRef}
      className="tlr-sec-editor-shell"
      data-variant={prose ? "prose" : undefined}
      // Set here, not on .tlr-sec-editor below (2026-08-15 — caught same-session as the
      // headline-centering regression): the foot add-cluster (+Subheading/+Paragraph/…)
      // is `.tlr-sec-editor`'s SIBLING, not its descendant, so a width constraint scoped to
      // the card alone left the cluster spanning the shell's full width underneath a
      // narrower card. Both now read the same attribute/variable off their shared parent.
      data-keep-narrow={block.image && block.keep_narrow ? "" : undefined}
      style={
        block.image && block.keep_narrow
          ? ({ "--tlr-keep-narrow-width": `${READING_COLUMN}px` } as CSSProperties)
          : undefined
      }
      onBlur={onSectionBlur}
    >
      {/* The left spine: a recessed rail carrying the active element's caret tick and
          its per-element controls, positioned at --tlr-active-top (AC-7/AC-8). The
          Section-level arrange (reorder/Remove the whole Section) is the OUTER altitude
          — owned by the block stack around this editor, not here. */}
      <div className="tlr-sec-spine" contentEditable={false}>
        <div
          className="tlr-sec-spine-active"
          // Revealed only once positioned (data-ready) so it never paints at a stale spot + jumps.
          data-ready={tabReady || undefined}
          // The box it connects to draws a lighter border when that box is a cta editor, so the
          // tab matches it — a connected tab in a different ink reads as two things, not one.
          data-kind={activeIsCta ? "cta" : undefined}
          // +1px so the tab's bottom edge lands ON the box's top border and the two merge
          // (the tab has no bottom border). --tlr-active-top is the box, not the element.
          style={{ top: "calc(var(--tlr-active-top, 0px) + 1px)" }}
        >
          {/* No rail on a no-offers surface (a table cell): nothing to reorder inside it (Jony). */}
          {focused && activeContentIndex != null && offers.length > 0 ? (
            // Uniform per-element controls — EVERY content node (h3 AND p) reorders +
            // removes the same way (subheadings use paragraph logic). NavButton is the
            // shared directional-nav primitive (the spine reorder arrows).
            <div className="tlr-sec-spine-controls" role="group" aria-label={named(`${railLabel} controls`)}>
              {/* THE SCOPE SWITCH, and it only exists in a bullet (Jony, 2026-09-10). It is a
                  word rather than a second pair of arrows: the rail had no visible scope at
                  all, which is why "do these arrows move the bullet or the list?" was
                  unanswerable. Naming the scope answers it; making the name the control keeps
                  the rail at four elements instead of five, and keeps one meaning per
                  control. aria-pressed, not a toggle-looking button, because it IS a state. */}
              {inListItem ? (
                <button
                  type="button"
                  className="tlr-sec-spine-scope"
                  aria-pressed={scope === "list"}
                  title={
                    scope === "item"
                      ? "These controls act on this bullet. Click to act on the whole list."
                      : "These controls act on the whole list. Click to act on this bullet."
                  }
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setRailScope(scope === "item" ? "list" : "item")}
                >
                  {railLabel}
                </button>
              ) : null}
              {/* THE NUMBERED SWITCH (0340, Jony): `ol` is a property of this list, so it lives on
                  its rail, not as a sixth foot offer (PQ-27). A state, so aria-pressed. */}
              {inListItem && isList(activeContentNode) ? (
                <button
                  type="button"
                  className="tlr-sec-spine-scope"
                  aria-pressed={activeContentNode.type === "ol"}
                  title="Number this list's items in order"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    // The tag changes, so the items remount: put the caret back in this item.
                    pendingCaret.current = { addr: activeAddr, offset: 0 };
                    onChange(
                      setListKind(block, activeContentIndex, activeContentNode.type === "ol" ? "ul" : "ol"),
                    );
                  }}
                >
                  Numbered
                </button>
              ) : null}
              <NavButton
                direction="up"
                label={`Move ${railLabel} up`}
                variant="muted"
                disabled={railAtStart}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => railMove(activeContentIndex, "up")}
              />
              <NavButton
                direction="down"
                label={`Move ${railLabel} down`}
                variant="muted"
                disabled={railAtEnd}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => railMove(activeContentIndex, "down")}
              />
              {/* THE one delete primitive (PQ-24). This was a raw <button> with a class that
                  had NO styling behind it, so the block spine's delete never reddened at all —
                  on any screen, in any state. That is the drift the primitive exists to end. */}
              {/* Delete follows the SAME scope as the arrows. Two different scopes inside one
                  control group, with nothing signalling the difference, is how an author
                  deletes a list they meant to trim by one bullet. */}
              <DeleteButton
                label={`Remove ${railLabel}`}
                className="tlr-sec-spine-btn"
                onClick={() => railRemove(activeContentIndex)}
              />
              {/* BLOCKS-10: inserting an inline citation now lives in the selection bubble
                  (Bold · Link · Cite), not the spine — John, 2026-07-02. */}
            </div>
          ) : null}
          {/* headline: no element controls — its empty spine signifies it is permanent. */}
        </div>
      </div>

      <div
        ref={columnRef}
        className={listen ? "tlr-sec-editor tlr-listen-row" : "tlr-sec-editor"}
        data-band={band}
        onClick={(e) => {
          // Clicking in prose clears a float selection (click-to-select parity, PQ-10).
          const t = e.target as HTMLElement;
          if (!t.closest(".tlr-sec-figure")) setSelectedImage(false);
        }}
      >
        {/* "Keep narrow" sits beside the headline, not below the image (John, 2026-08-15).
            Two passes: the first sat it in the wrong place, read the wrong state, and
            hand-rolled a bordered chip's worth of new chrome; the second moved and relabeled
            it but still hand-rolled the chrome instead of reaching for the Button primitive
            — the SAME primitive `.tlr-view-link` already uses for this exact idiom (a quiet
            blue action beside a heading). "This should be canon by now" (John) — it is:
            `variant="text"` IS that canon, and every workbench control in this voice should
            route through it rather than re-deriving border:none/background:none/padding:0
            per call site. Sits immediately after the headline (flex-start, the row's default
            — not space-between, which was pushing it to the row's far edge instead of
            reading as "next to the title" like every other inline control here).
            Only rendered when it would do something — see `pageIsWide` prop doc. */}
        {prose ? null : (
        <div className="tlr-sec-headline-row">
          {renderEditable(entries[0])}
          {block.image && pageIsWide ? (
            // Button (the primitive) carries no contentEditable prop — wrapped rather than
            // fought, matching every other non-prose sibling in this shell (spine, figure
            // controls, add-cluster) that opts OUT of the ancestor's editable region the same
            // explicit way. No aria-pressed for the same reason `.tlr-view-link` has none:
            // the label itself names the action, not a state, so there is no pressed/
            // unpressed toggle semantic to expose — reading "Compact" already tells an AT
            // user what happens next, the same way "View" does.
            <span contentEditable={false}>
              <Button
                variant="text"
                className="tlr-sec-keep-narrow-toggle"
                onClick={() => onChange({ ...block, keep_narrow: !block.keep_narrow })}
              >
                {/* THE LABEL NAMES THE ACTION, not the current state (same rule FloatControls'
                    side toggle follows) — pressing it while full-width COMPACTS the section, so
                    it reads "Compact"; pressing it while compact returns it to full width. */}
                {block.keep_narrow ? "Full Width" : "Compact"}
              </Button>
            </span>
          ) : null}
        </div>
        )}

        {/* The single floated image — emitted BEFORE the content so CSS float wraps
            them (the §9 composition; the float reflows with the width handle). */}
        {block.image
          ? ((img: FigureNode) => {
              const placementClass =
                band === "phone" || band === "inline"
                  ? "tlr-float-full"
                  : img.placement === "float-left"
                    ? "tlr-float-left"
                    : "tlr-float-right";
              const drawWidth = band === "desktop" ? img.float_width ?? 400 : 400;
              return (
                <figure
                  className={`tlr-sec-figure ${placementClass}`}
                  data-float-width={drawWidth}
                  data-selected={selectedImage || undefined}
                  contentEditable={false}
                  tabIndex={0}
                  role="group"
                  aria-label={`Floated image: ${img.alt}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedImage(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedImage(true);
                    } else if (
                      selectedImage &&
                      floatControlsVisible &&
                      (e.key === "ArrowLeft" || e.key === "ArrowRight")
                    ) {
                      e.preventDefault();
                      applyImagePlacement(e.key === "ArrowLeft" ? "float-left" : "float-right");
                    }
                  }}
                >
                  <img
                    className="tlr-sec-figure-image"
                    src={`/api/media/${encodeURIComponent(img.media_id)}?w=${drawWidth}`}
                    alt={img.alt}
                    loading="lazy"
                  />
                  <FloatCaption caption={img.caption ?? ""} editing={selectedImage}
                    onChange={(c) => onChange(setImageCaption(block, c))} />
                  {selectedImage && floatControlsVisible ? (
                    <div className="tlr-sec-figure-controls" contentEditable={false}>
                      <FloatControls
                        placement={img.placement}
                        floatWidth={img.float_width ?? 400}
                        showWidth={widthChoiceVisible}
                        onSetPlacement={applyImagePlacement}
                        onSetWidth={(w) => onChange(setImageWidth(block, w))}
                        onRemove={applyImageRemove}
                      />
                    </div>
                  ) : null}
                </figure>
              );
            })(block.image)
          : null}

        {/* The content list — prose (h3/p) renders as a contentEditable line; a cta renders
            its label/href form via CtaBlockEditor (it is not prose); a list renders a real
            <ul> whose <li>s are each an ordinary editable line. The <ul> itself is NOT
            editable — every editable surface here is a single node's runs, which is what
            keeps the projection airtight (the browser can never be handed a container to
            restructure). */}
        {(block.content ?? []).map((n, i) =>
          n.type === "cta" ? (
            <CtaBlockEditor
              key={`c${i}`}
              cta={n} listen={listen}
              onChange={(next) => onChange(setCta(block, i, next))}
              onFocus={() => {
                setActiveKey(`c${i}`);
                setFocused(true);
              }}
              active={focused && activeKey === `c${i}`}
              onRoot={(el) => setCtaRef(`c${i}`, el)}
            />
          ) : isList(n) ? (
            // The list's own tag, so the editor numbers an `ol` exactly as the page will (PQ-23).
            (() => {
              const ListTag = n.type === "ol" ? "ol" : "ul";
              return (
                <ListTag key={`c${i}`} className="tlr-sec-list">
                  {((n as AnyList).items ?? []).map((_it, j) =>
                    renderEditable(entryByKey.get(`c${i}.i${j}`)!),
                  )}
                </ListTag>
              );
            })()
          ) : (
            renderEditable(entryByKey.get(`c${i}`)!)
          ),
        )}

      </div>

      {/* The foot add-cluster, narrowed by `offers` on a callout or a cell. */}
      <SectionAddCluster
        offers={offers}
        showImage={!hasImage(block) && !prose}
        onAdd={addContent}
        onImage={async () => {
          const r = await pickImage({ metadata: "alt", title: "Insert image" });
          if (r) commitImageInsert({ media_id: r.media_id, alt: r.alt ?? "" });
        }}
      />

      {bubble ? (
        <SelectionBubble
          rect={bubble.rect}
          bold={bubble.bold}
          italic={bubble.italic}
          href={bubble.href}
          linkOpen={bubble.linkOpen}
          onToggleBold={() => applyMark("strong")}
          onToggleItalic={() => applyMark("em")}
          label={cellMarks ? bubble.label : undefined}
          onToggleLabel={cellMarks ? () => applyMark("label") : undefined}
          onOpenLink={openLink}
          onCommitLink={commitLink}
          onCancelLink={cancelLink}
          citations={citations}
          citeOpen={bubble.citeOpen}
          onOpenCite={openCite}
          onPickCite={pickCite}
          onCancelCite={cancelCite}
        />
      ) : null}
    </div>
  );
}
