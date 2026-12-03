import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from "react";

import styles from "./MediaTileGrid.module.scss";
import { moveIndex, movedAnnouncement, pressMove, slotAt, TOUCH_HOLD_MS, type PressKind, type Slot } from "./media-tile-math";

// MediaTileGrid — the ONE Workbench grid of media tiles (BACKLOG-0434, John 2026-10-16: "level up
// workbench image and video experience"). The image gallery's tile grid was inline markup in
// GalleriesEditor and the video gallery had none, so two galleries edited two ways. Both now draw
// this: a cover per tile, an optional title under it, a flag slot for what keeps the item from
// publishing ("Alt needed", "Link needed"), and a click or Enter that opens the item. The host
// draws each tile's picture (an image thumb, a film's poster and chip); the grid owns the layout,
// the focus language, the flag and the drag.
//
// DRAG TO REORDER, hand-rolled on pointer events (no dependency, the DragHandle precedent). Order
// is the content here (PQ-29's exemption), so moving a tile is a first-class gesture:
//   • mouse or pen: press and move 5px; a click that wobbles less is still a click;
//   • touch: rest the finger 300ms, then move. A finger that moves first is scrolling the page or
//     the rail, so the gesture is never taken from it (PQ-10: a phone scrolls as a phone does);
//   • Escape cancels; the drop announces the new place in a live region.
// While dragging, the tiles reflow around the gap the tile would drop into, so the gap IS the
// drop indicator. Keyboard parity is the host's item panel (Move to top / up / down): a tile is
// a native button, so Enter and Space open it and Tab walks the grid in order.
//
// The geometry is measured once at the drag's start, in the list's own content coordinates, so a
// page scroll or a rail scroll mid-drag moves the pointer, never the slots under it.

export interface MediaTile {
  /** Stable across a reorder (the React key). */
  key: string | number;
  /** The tile's index in the host's array (a filter may hide others). */
  index: number;
  /** The tile's picture, drawn by the host. */
  media: ReactNode;
  /** The accessible name, which states the action ("Edit image: …"). */
  label: string;
  /** The item in a sentence, for the live region ("Tailor Build", "image 3"). */
  name: string;
  /** Shown under the frame, when the item has one. */
  title?: string;
  /** What keeps this item from publishing, or nothing. */
  flag?: string | null;
  /** `hold` (default): the flag is what keeps the item off the page, in the error red. `advisory`:
   *  the item saves, but something is still worth doing (a stored film without a description), in
   *  a quiet tone, so red keeps meaning "this will not save" (v1.1.1 review L-2, Jony). */
  flagTone?: "hold" | "advisory";
  /** The native tooltip. */
  tooltip?: string;
}

export interface MediaTileGridProps {
  tiles: MediaTile[];
  /** The list's accessible name ("Images in Event Recap", "Films"). */
  label: string;
  onOpen: (index: number) => void;
  /** Present → the tiles drag to reorder. Called with the host's indices. */
  onReorder?: (from: number, to: number) => void;
  /** `grid` wraps; `rail` is one scrolling row (the video gallery's slide layout). */
  layout?: "grid" | "rail";
  /** The tile's frame: 4:3 (a gallery image, as it publishes) or a film's aspect. */
  aspect?: "4:3" | "16:9" | "9:16";
  /** A host ref for one tile's item (scrolling a just-added tile into view). */
  tileRef?: (index: number) => Ref<HTMLLIElement> | undefined;
}

type Press = {
  pointerId: number;
  kind: PressKind;
  pos: number;
  startX: number;
  startY: number;
  /** The press point in the list's content coordinates. */
  startCX: number;
  startCY: number;
  held: boolean;
  active: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};
type Drag = { from: number; over: number; dx: number; dy: number };

function assignRef<T>(ref: Ref<T> | undefined, el: T | null) {
  if (!ref) return;
  if (typeof ref === "function") ref(el);
  else (ref as MutableRefObject<T | null>).current = el;
}

export function MediaTileGrid({
  tiles,
  label,
  onOpen,
  onReorder,
  layout = "grid",
  aspect = "4:3",
  tileRef,
}: MediaTileGridProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const itemRefs = useRef<(HTMLLIElement | null)[]>([]);
  const press = useRef<Press | null>(null);
  const slots = useRef<Slot[]>([]);
  // The click a drag's release produces is not an open. Armed by the drop (or an Escape), spent by
  // that one click, and disarmed by the NEXT press — never a time window, which swallowed a real
  // click made just after a drop (Tier 3, 2026-10-17: the Film panel never opened).
  const suppressClick = useRef(false);
  const detach = useRef<(() => void) | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [announcement, setAnnouncement] = useState("");

  // The window listeners act on the LATEST tiles and callbacks, never a stale render.
  const latest = useRef({ tiles, onReorder, layout });
  latest.current = { tiles, onReorder, layout };
  const dragRef = useRef<Drag | null>(null);

  // Unmounting mid-press: the window listeners go, and so does a touch hold still counting down
  // (it would begin a drag on a grid that is gone; v1.1.1 review L-4).
  useEffect(
    () => () => {
      const timer = press.current?.timer;
      if (timer) clearTimeout(timer);
      detach.current?.();
    },
    [],
  );

  function toContent(clientX: number, clientY: number) {
    const ul = listRef.current!;
    const r = ul.getBoundingClientRect();
    return { x: clientX - r.left + ul.scrollLeft, y: clientY - r.top + ul.scrollTop };
  }

  function measure(): Slot[] {
    const ul = listRef.current!;
    const r = ul.getBoundingClientRect();
    return itemRefs.current.slice(0, latest.current.tiles.length).map((li) => {
      const b = li!.getBoundingClientRect();
      return { left: b.left - r.left + ul.scrollLeft, top: b.top - r.top + ul.scrollTop, width: b.width, height: b.height };
    });
  }

  function show(next: Drag | null) {
    dragRef.current = next;
    setDrag(next);
  }

  function end() {
    const p = press.current;
    if (p?.timer) clearTimeout(p.timer);
    press.current = null;
    detach.current?.();
    detach.current = null;
    show(null);
  }

  function begin() {
    const p = press.current;
    if (!p || !listRef.current) return;
    p.active = true;
    slots.current = measure();
    show({ from: p.pos, over: p.pos, dx: 0, dy: 0 });
  }

  function follow(clientX: number, clientY: number) {
    const p = press.current;
    const ul = listRef.current;
    if (!p || !ul) return;
    // A rail scrolls itself under a tile held near its edge, so a film can travel past the fold.
    if (latest.current.layout === "rail") {
      const r = ul.getBoundingClientRect();
      if (clientX < r.left + 32) ul.scrollLeft -= 12;
      else if (clientX > r.right - 32) ul.scrollLeft += 12;
    }
    const { x, y } = toContent(clientX, clientY);
    const over = Math.max(0, slotAt(slots.current, x, y));
    const from = slots.current[p.pos];
    const to = slots.current[over] ?? from;
    show({ from: p.pos, over, dx: x - p.startCX + from.left - to.left, dy: y - p.startCY + from.top - to.top });
  }

  function drop() {
    const d = dragRef.current;
    const { tiles: now, onReorder: reorder } = latest.current;
    suppressClick.current = true;
    // The click a mouse release makes fires in this same task; one that never comes (a touch drag
    // ends in no click) must not leave the next real click eaten (Cesar L-5).
    setTimeout(() => (suppressClick.current = false), 0);
    if (d && reorder && d.over !== d.from) {
      reorder(now[d.from].index, now[d.over].index);
      setAnnouncement(movedAnnouncement(now[d.from].name, d.over, now.length));
    }
    end();
  }

  function onPointerDown(e: ReactPointerEvent<HTMLLIElement>, pos: number) {
    if (!onReorder || tiles.length < 2) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // A press whose release never reached us (a window that lost the pointer) must not hold the
    // grid hostage: the new press replaces it. A new press also disarms a suppression no click
    // spent (a touch drag ends in no click at all).
    if (press.current) end();
    suppressClick.current = false;
    const kind: PressKind = e.pointerType === "touch" || e.pointerType === "pen" ? e.pointerType : "mouse";
    const c = toContent(e.clientX, e.clientY);
    const p: Press = {
      pointerId: e.pointerId,
      kind,
      pos,
      startX: e.clientX,
      startY: e.clientY,
      startCX: c.x,
      startCY: c.y,
      held: false,
      active: false,
      timer: null,
    };
    press.current = p;
    if (kind === "touch") {
      p.timer = setTimeout(() => {
        if (press.current !== p) return;
        p.held = true;
        begin();
      }, TOUCH_HOLD_MS);
    }

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== p.pointerId) return;
      if (!p.active) {
        const verdict = pressMove(p.kind, Math.hypot(ev.clientX - p.startX, ev.clientY - p.startY), p.held);
        if (verdict === "cancel") return end();
        if (verdict === "wait") return;
        begin();
      }
      follow(ev.clientX, ev.clientY);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== p.pointerId) return;
      if (p.active) drop();
      else end();
    };
    const cancel = (ev: PointerEvent) => {
      if (ev.pointerId === p.pointerId) end();
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !p.active) return;
      ev.preventDefault();
      ev.stopPropagation(); // the Escape is the drag's, not the dialog's around it
      suppressClick.current = true;
      setAnnouncement("Move cancelled.");
      end();
    };
    // A held finger owns the gesture: the page must not scroll under the tile it carries. React's
    // touch handlers are passive, so this one is the platform's own, non-passive.
    const touchMove = (ev: TouchEvent) => {
      if (p.active || p.held) ev.preventDefault();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    window.addEventListener("touchmove", touchMove, { passive: false });
    detach.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("touchmove", touchMove);
    };
  }

  const shown = drag ? moveIndex(tiles, drag.from, drag.over) : tiles;
  const dragged = drag ? tiles[drag.from] : null;

  return (
    <>
      <ul
        ref={listRef}
        className={layout === "rail" ? `${styles.list} ${styles.rail}` : styles.list}
        data-aspect={aspect}
        aria-label={label}
        onClickCapture={(e) => {
          // `detail` 0 is a keyboard click (Enter, Space): never the drag's, always an open.
          if (suppressClick.current && e.detail > 0) {
            suppressClick.current = false;
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        {shown.map((tile, pos) => {
          const isDragged = tile === dragged;
          const style: CSSProperties | undefined =
            isDragged && drag ? { transform: `translate(${drag.dx}px, ${drag.dy}px)` } : undefined;
          return (
            <li
              key={tile.key}
              ref={(el) => {
                itemRefs.current[pos] = el;
                assignRef(tileRef?.(tile.index), el);
              }}
              className={isDragged ? `${styles.item} ${styles.dragging}` : styles.item}
              style={style}
              data-dragging={isDragged || undefined}
              onPointerDown={(e) => onPointerDown(e, pos)}
              // An <img> is natively draggable; that drag would end ours with a pointercancel.
              onDragStart={(e) => e.preventDefault()}
              // A long press on a phone opens the image's own menu; the press is ours now.
              onContextMenu={(e) => {
                if (press.current) e.preventDefault();
              }}
            >
              <button
                type="button"
                className={styles.tile}
                data-media-tile=""
                onClick={() => onOpen(tile.index)}
                title={tile.tooltip}
                aria-label={tile.label}
              >
                <span className={styles.frame}>
                  {tile.media}
                  {tile.flag ? (
                    <span className={styles.flag} data-tone={tile.flagTone ?? "hold"}>
                      {tile.flag}
                    </span>
                  ) : null}
                </span>
                {tile.title ? <span className={styles.title}>{tile.title}</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
      <p className={styles.live} role="status">
        {announcement}
      </p>
    </>
  );
}
