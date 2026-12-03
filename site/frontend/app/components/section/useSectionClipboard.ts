// BACKLOG-0452 — the Section editor's clipboard: copy and cut write the readable text and the
// Tailor flavour (runs, cite atoms, and the record of each cited source); paste reads the Tailor
// flavour first, through its gate, and falls back to `sanitizePaste` for everything else.
//
// The pure half (the gate, the remap, the readable `[n]` text) is lib/section/section-clipboard.ts.
// This file is the DOM half: which lines the selection covers, and the commit. The paste path
// moved here from SectionEditor.tsx unchanged for foreign content (AC-6).
//
// SCOPE OF A SELECTION. Each line of a Section is its own editing host, so a selection can start
// in one line and end in another. Every line it touches contributes its covered characters, in
// order; the headline and subheadings come along as plain paragraphs (a heading carries no
// marks). A cut removes exactly those characters from each line; an emptied optional line then
// dissolves on blur, as typing it empty would. Cutting never touches the Citations block: a
// source stays even when its last marker went with the cut (AC-4).
import { useCallback, type MutableRefObject } from "react";

import {
  TAILOR_SECTION_MIME,
  parseTailorClip,
  pasteFromClip,
  readableClip,
  serializeClip,
  type SourceLike,
} from "../../lib/section/section-clipboard";
import { sanitizePaste } from "../../lib/section/section-paste";
import {
  applyPaste,
  deleteRange,
  getNode,
  nodeText,
  paragraph,
  setNode,
  type NodeAddr,
  type Paragraph,
  type SectionBlock,
} from "../../lib/section/section-model";
import type { Citation } from "../../lib/section/citations-block";
import { useToast } from "../primitives/Toast";
import { readLineSelection } from "./caret";

type Caret = { addr: NodeAddr; offset: number };
/** A page's source as the editor holds it, and the sources a paste brings (0452). */
export type PageSource = SourceLike;
export type PastedSources = Citation[];

export function useSectionClipboard(args: {
  block: SectionBlock;
  entries: readonly { key: string; addr: NodeAddr }[];
  lineRefs: MutableRefObject<Map<string, HTMLElement | null>>;
  /** Commit the next block (and any sources the paste brings) with the caret to restore. */
  commit: (next: SectionBlock, caret: Caret, sources?: Citation[]) => void;
  /** The page's sources (BlockStack, from the first Citations block). */
  sources: readonly SourceLike[];
  /** True where the editor can add sources to the page (a top-level Section). A Callout's or a
   *  Table's own Section cannot; a paste there keeps only the markers the page already has. */
  adoptsSources: boolean;
}) {
  const { block, entries, lineRefs, commit, sources, adoptsSources } = args;
  const toast = useToast();

  /** The covered [start, end) of every line the selection touches, in reading order. */
  const covered = useCallback((): {
    addr: NodeAddr;
    start: number;
    end: number;
  }[] => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return [];
    const range = sel.getRangeAt(0);
    const out: { addr: NodeAddr; start: number; end: number }[] = [];
    for (const entry of entries) {
      const el = lineRefs.current.get(entry.key);
      if (!el || !range.intersectsNode(el)) continue;
      const node = getNode(block, entry.addr);
      if (!node) continue;
      const len = nodeText(node).length;
      const start = el.contains(range.startContainer)
        ? charAt(el, range.startContainer, range.startOffset)
        : 0;
      const end = el.contains(range.endContainer)
        ? Math.min(len, charAt(el, range.endContainer, range.endOffset))
        : len;
      if (end > start) out.push({ addr: entry.addr, start, end });
    }
    return out;
  }, [block, entries, lineRefs]);

  const write = useCallback(
    (
      e: React.ClipboardEvent,
      parts: { addr: NodeAddr; start: number; end: number }[],
    ): boolean => {
      if (parts.length === 0) return false;
      const paragraphs: Paragraph[] = parts.map(({ addr, start, end }) => {
        const node = getNode(block, addr)!;
        const len = nodeText(node).length;
        const slice = deleteRange(deleteRange(node, end, len), 0, start);
        // A heading's runs are plain text runs; a paragraph or a bullet keeps marks and markers.
        return paragraph((slice.inlines ?? []) as Paragraph["inlines"]);
      });
      const readable = readableClip(paragraphs, sources);
      e.preventDefault();
      e.clipboardData.setData("text/html", readable.html);
      e.clipboardData.setData("text/plain", readable.text);
      e.clipboardData.setData(
        TAILOR_SECTION_MIME,
        serializeClip(paragraphs, sources),
      );
      return true;
    },
    [block, sources],
  );

  const onCopy = useCallback(
    (e: React.ClipboardEvent) => void write(e, covered()),
    [covered, write],
  );

  const onCut = useCallback(
    (e: React.ClipboardEvent) => {
      const parts = covered();
      if (!write(e, parts)) return;
      // Last line first, so an earlier line's offsets are untouched by a later delete.
      let next = block;
      for (const { addr, start, end } of [...parts].reverse()) {
        const node = getNode(next, addr);
        if (node) next = setNode(next, addr, deleteRange(node, start, end));
      }
      commit(next, { addr: parts[0].addr, offset: parts[0].start });
    },
    [block, commit, covered, write],
  );

  const onPaste = useCallback(
    (e: React.ClipboardEvent, addr: NodeAddr) => {
      e.preventDefault();
      const key = entries.find(
        (x) => JSON.stringify(x.addr) === JSON.stringify(addr),
      )?.key;
      const el = key ? lineRefs.current.get(key) : undefined;
      const sel = el ? readLineSelection(el) : null;
      if (!sel) return;
      const node = getNode(block, addr);
      const intoHeading = node?.type === "h2" || node?.type === "h3";
      const clip = parseTailorClip(
        e.clipboardData.getData(TAILOR_SECTION_MIME),
      );
      let pasted: Paragraph[];
      let add: Citation[] = [];
      if (clip) {
        const out = pasteFromClip(clip, sources, {
          adoptsSources,
          intoHeading,
        });
        pasted = out.paragraphs;
        add = out.add;
        // AC-7: a heading slot keeps the words and drops the markers (as it always has), and says so.
        if (out.citesDropped) {
          toast({
            tone: "info",
            message: "Citations aren't kept in a heading.",
            dedupeKey: "paste-cites",
          });
        }
      } else {
        const html = e.clipboardData.getData("text/html");
        const plain = e.clipboardData.getData("text/plain");
        pasted = sanitizePaste(html || escapeForPaste(plain)); // AC-10: never a heading/image
      }
      const { block: next, caret } = applyPaste(
        block,
        addr,
        sel.start,
        sel.end,
        pasted,
      );
      commit(next, caret, add.length > 0 ? add : undefined);
    },
    [adoptsSources, block, commit, entries, lineRefs, sources, toast],
  );

  return { onCopy, onCut, onPaste };
}

/** The character offset of a DOM position within a line, by the text a Range from the line's start holds. Unlike
 *  `domOffsetToChar` it reads a position on an ELEMENT boundary (a triple-click, a whole-line select) as itself, not
 *  as the end of the line. A cite atom is one character in both the DOM and the model. */
function charAt(el: HTMLElement, node: Node, offset: number): number {
  const r = document.createRange();
  r.setStart(el, 0);
  r.setEnd(node, offset);
  return r.toString().length;
}

// Treat plain-text paste as entity-escaped so a pasted literal "<b>hi</b>" round-trips
// to literal characters through the sanitizer rather than being parsed.
function escapeForPaste(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
