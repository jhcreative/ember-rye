import { useEffect, useState, type RefObject } from "react";

import { type CitationsBlock } from "../../lib/section/citations-block";

// BACKLOG-0446 AC-2 — an insert that lands anywhere but the slot clicked says where it went, on
// the block, and is scrolled to. The one case left is a click below a LAST citations block
// (pinnedInsertIndex). Before this, the block appeared out of view and John found it by scrolling.
// The note's index is the stack's, so any reorder or removal clears it (`clear`).
export function useMovedInsert(frameRef: RefObject<HTMLDivElement | null>) {
  const [moved, setMoved] = useState<{ at: number; note: string } | null>(null);
  useEffect(() => {
    if (!moved) return;
    const item = frameRef.current?.querySelectorAll(":scope > .tlr-blockstack-item")[moved.at];
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    item?.scrollIntoView?.({ block: "center", behavior: still ? "auto" : "smooth" });
  }, [moved, frameRef]);
  /** After an insert: `at` is where it landed, `asked` the slot clicked, `blocks` the stack before. */
  const record = (at: number, asked: number, blocks: readonly { type: string }[]) => {
    if (at === asked) return setMoved(null);
    const name = ((blocks[at] as CitationsBlock | undefined)?.title ?? "").trim() || "the sources";
    setMoved({ at, note: `Added above ${name}: the sources stay last.` });
  };
  return { moved, record, clear: () => setMoved(null) };
}
