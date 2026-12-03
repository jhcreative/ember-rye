import { useEffect, useRef } from "react";

// Stable row keys, and focus that follows the row (v1.1.6 cold review m-2).
//
// A row list keyed by index swaps the DATA under the same DOM nodes when a row moves, so focus
// stays at the old index, now another row's button: a keyboard author who presses "Move row down"
// twice moves the row and then moves it back. "Remove row" unmounts the focused button and drops
// focus to <body>. Rows carry no id of their own (the stored block has none, and none is added to
// it), so this keeps a parallel list of ids, moved and spliced with the rows, and after the
// re-render puts focus where the author's hand was:
//   - after a move, the same arrow on the same row; at an edge, where that arrow is disabled, the
//     row's other arrow;
//   - after a remove, the next row's first field, else the row above's, else the "Add row" button.
//
// Written for the Facts editor. The FAQ editor (FaqBlockEditor.tsx) has the same index-keyed
// pattern and can take this hook unchanged.

type Pending = { id: number | null; selectors: string[] };

export function useRowFocus(count: number, addSelector: string) {
  const ids = useRef<number[]>([]);
  const nextId = useRef(0);
  const rows = useRef(new Map<number, HTMLElement>());
  const list = useRef<HTMLElement | null>(null);
  const pending = useRef<Pending | null>(null);

  // A change from outside (the first load, a restored draft) only adds or drops rows at the end,
  // so the ids follow the count; a move or remove from here has already updated them.
  while (ids.current.length < count) ids.current.push(nextId.current++);
  if (ids.current.length > count) ids.current.length = count;

  useEffect(() => {
    const want = pending.current;
    if (!want) return;
    pending.current = null;
    const scope = want.id === null ? list.current : rows.current.get(want.id);
    for (const sel of want.selectors) {
      const el = scope?.querySelector<HTMLElement>(sel);
      if (el && !(el as HTMLButtonElement).disabled) {
        el.focus();
        return;
      }
    }
  });

  return {
    keys: ids.current.slice(0, count),
    listRef: (el: HTMLElement | null) => {
      list.current = el;
    },
    rowRef: (id: number) => (el: HTMLElement | null) => {
      if (el) rows.current.set(id, el);
      else rows.current.delete(id);
    },
    /** Call with the move: the row at `index` goes one step `dir`. */
    moved(index: number, dir: "up" | "down") {
      const target = dir === "up" ? index - 1 : index + 1;
      const list = ids.current;
      if (target < 0 || target >= list.length) return;
      [list[index], list[target]] = [list[target], list[index]];
      const other = dir === "up" ? "down" : "up";
      pending.current = {
        id: list[target],
        selectors: [
          `[aria-label="Move row ${dir}"]`,
          `[aria-label="Move row ${other}"]`,
        ],
      };
    },
    /** Call with the remove of the row at `index`. */
    removed(index: number) {
      const list = ids.current;
      if (index < 0 || index >= list.length) return;
      list.splice(index, 1);
      const neighbour = list[index] ?? list[index - 1];
      pending.current =
        neighbour === undefined
          ? { id: null, selectors: [addSelector] }
          : { id: neighbour, selectors: ["input"] };
    },
  };
}
