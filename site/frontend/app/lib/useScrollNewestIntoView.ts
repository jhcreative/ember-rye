import { useEffect, useRef, useState } from "react";

// Shared by GalleriesEditor, ReviewsEditor, and CustomFeedEditor (John, 2026-09-01) — three
// editors that APPEND new content to an author-ordered list (gallery items, reviews, custom
// feed records) rather than re-sort it: the array order is the published display order
// (core/portability/canonical.py: "List ORDER is content ... Never sorted"), so a new item
// can't just be prepended the way a plain, order-agnostic image library can be. The
// findability fix here is scrolling the new item into view where it actually landed, not
// moving it.
//
// `K` is whatever identifies "which item is the one just added" for a given call site — a
// plain index (ReviewsEditor, CustomFeedEditor) or a compound key (GalleriesEditor, which has
// many galleries and needs {gi, index}). The caller marks the new item with `markAdded`, then
// conditionally hands `ref` to that one item's DOM node on the next render; once the ref is
// live, this effect scrolls it into view and clears the mark (so scrolling only happens once,
// right after the add, not on every re-render).
export function useScrollNewestIntoView<T extends HTMLElement, K = number>(
  scrollOptions: ScrollIntoViewOptions = { block: "nearest", behavior: "smooth" },
) {
  const [justAdded, setJustAdded] = useState<K | null>(null);
  const ref = useRef<T | null>(null);

  useEffect(() => {
    if (justAdded !== null && ref.current) {
      ref.current.scrollIntoView(scrollOptions);
      setJustAdded(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a caller's inline scrollOptions is a new object every render; only justAdded should re-trigger the scroll
  }, [justAdded]);

  return { justAdded, markAdded: setJustAdded, ref };
}
