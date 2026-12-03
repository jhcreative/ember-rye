// Pure reorder maths for the MediaTileGrid primitive (BACKLOG-0434), in a plain `.ts` module so
// Vitest's node environment tests it directly (the `drag-handle-math.ts` pattern). The component
// is a thin shell over these: where a press becomes a drag, which slot a pointer is over, how an
// array moves, and what the live region says afterwards.

/** A tile's slot, in the grid's own content coordinates (scroll-independent). */
export interface Slot {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A mouse or pen drag starts once the pointer has travelled this far: a click that wobbles a
 *  pixel or two is still a click, and opens the item. */
export const DRAG_START_PX = 5;
/** A touch drag starts after the finger has rested this long on a tile. Before that the gesture
 *  belongs to the page: a finger that moves first is scrolling, never dragging (PQ-10). */
export const TOUCH_HOLD_MS = 300;
/** How far a resting finger may drift before the hold gives way to a scroll. */
export const TOUCH_SLOP_PX = 8;

export type PressKind = "mouse" | "pen" | "touch";

/**
 * What a pointer movement during a press means. `held` is true once the touch hold has elapsed
 * (the component's timer flips it); a mouse never waits for it.
 *
 *   "drag"   — start (or continue) dragging the tile
 *   "wait"   — not yet: keep watching
 *   "cancel" — this press is a scroll, not a drag; stop watching it
 */
export function pressMove(kind: PressKind, distance: number, held: boolean): "drag" | "wait" | "cancel" {
  if (kind !== "touch") return distance >= DRAG_START_PX ? "drag" : "wait";
  if (held) return "drag";
  return distance > TOUCH_SLOP_PX ? "cancel" : "wait";
}

/** `list` with the item at `from` moved to `to` (both clamped into range); a new array. */
export function moveIndex<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  if (out.length === 0) return out;
  const f = Math.max(0, Math.min(from, out.length - 1));
  const t = Math.max(0, Math.min(to, out.length - 1));
  if (f === t) return out;
  const [moved] = out.splice(f, 1);
  out.splice(t, 0, moved);
  return out;
}

/**
 * The slot a point is over: the one containing it; else, on the row the point is level with, the
 * nearest by horizontal distance; else the nearest by centre distance. The fallbacks make the gaps
 * between tiles and the space past a row's last tile honest drop targets, never dead zones, and a
 * pointer beside the last row's last tile means "here, at the end", not the row above it.
 */
export function slotAt(slots: readonly Slot[], x: number, y: number): number {
  if (slots.length === 0) return -1;
  const inside = slots.findIndex((s) => x >= s.left && x < s.left + s.width && y >= s.top && y < s.top + s.height);
  if (inside >= 0) return inside;
  const nearest = (candidates: number[], dist: (s: Slot) => number) =>
    candidates.reduce((best, i) => (dist(slots[i]) < dist(slots[best]) ? i : best), candidates[0]);
  const all = slots.map((_, i) => i);
  const level = all.filter((i) => y >= slots[i].top && y < slots[i].top + slots[i].height);
  const cx = (s: Slot) => s.left + s.width / 2;
  const cy = (s: Slot) => s.top + s.height / 2;
  if (level.length > 0) return nearest(level, (s) => Math.abs(x - cx(s)));
  return nearest(all, (s) => (x - cx(s)) ** 2 + (y - cy(s)) ** 2);
}

/** What the live region says after a move: the item by name, its new place, out of how many. */
export function movedAnnouncement(name: string, to: number, count: number): string {
  return `Moved ${name} to position ${to + 1} of ${count}.`;
}
