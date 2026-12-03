// Pure column-width math for the three-column Code editor — kept in a plain `.ts`
// module so Vitest (node env, `app/**/*.test.ts`) can unit-test it. The CodeColumns
// orchestrator is a thin shell over these.

export const COL_MIN = 44; // collapsed strip — a touch-width rail (Monaco gutter + header)
export const COL_MAX = 650; // expanded cap — ~600px wrapped text + ~50px gutter
export const DIVIDER = 24; // each drag divider's footprint, matching DragHandle's width (24px, PQ-25)
/** Below this row width three usable columns don't fit → sub-tab fallback. */
export const SUBTAB_BELOW = 720;

export type CodeKey = "html" | "scss" | "js";
export const CODE_KEYS: readonly CodeKey[] = ["html", "scss", "js"] as const;
export type Widths = Record<CodeKey, number>;
export type Collapsed = Record<CodeKey, boolean>;

// boundary 0 → [html, scss]; boundary 1 → [scss, js].
const BOUNDARIES: readonly [CodeKey, CodeKey][] = [
  ["html", "scss"],
  ["scss", "js"],
] as const;

export function boundaryKeys(boundary: number): [CodeKey, CodeKey] {
  return BOUNDARIES[boundary];
}

function clampCol(w: number): number {
  return Math.max(COL_MIN, Math.min(w, COL_MAX));
}

/**
 * Pairwise bounds for a divider: its draggable value is the LEFT column's width, and
 * the pair's sum is conserved as it drags — so the bounds keep BOTH neighbors inside
 * [COL_MIN, COL_MAX]. (left grows ⇒ right shrinks, and vice-versa.)
 */
export function boundaryBounds(widths: Widths, boundary: number): { min: number; max: number } {
  const [l, r] = BOUNDARIES[boundary];
  const total = widths[l] + widths[r];
  const min = Math.max(COL_MIN, total - COL_MAX); // right can't exceed COL_MAX
  const max = Math.min(COL_MAX, total - COL_MIN); // right can't drop below COL_MIN
  return { min, max: Math.max(min, max) };
}

/** Set the boundary's left column to `nextLeft`, handing the difference to the right
 *  neighbor (pair sum conserved, `nextLeft` clamped to the pairwise bounds). */
export function rebalance(widths: Widths, boundary: number, nextLeft: number): Widths {
  const [l, r] = BOUNDARIES[boundary];
  const total = widths[l] + widths[r];
  const { min, max } = boundaryBounds(widths, boundary);
  const left = Math.max(min, Math.min(nextLeft, max));
  return { ...widths, [l]: left, [r]: total - left };
}

/** A divider is draggable only when BOTH neighbors are expanded — dragging into or out
 *  of a pinned (collapsed) strip is a no-op, so the host disables that handle. */
export function canDrag(collapsed: Collapsed, boundary: number): boolean {
  const [l, r] = BOUNDARIES[boundary];
  return !collapsed[l] && !collapsed[r];
}

/** Equal thirds of the room (minus the two dividers), clamped — the default layout. */
export function equalThirds(room: number): Widths {
  const each = clampCol((room - DIVIDER * 2) / 3);
  return { html: each, scss: each, js: each };
}

/**
 * Fit stored widths into `room` (the row's content width): pin collapsed columns to
 * COL_MIN, distribute the remaining space among expanded columns by their stored ratio,
 * clamp each, and put the rounding remainder on the LAST expanded column so the three
 * always sum to the inner width exactly (no overflow, no gap). Pure — re-run on every
 * ResizeObserver tick and after a collapse toggle.
 */
export function fitWidths(widths: Widths, collapsed: Collapsed, room: number): Widths {
  const inner = room - DIVIDER * 2;
  const expanded = CODE_KEYS.filter((k) => !collapsed[k]);
  const out = { html: COL_MIN, scss: COL_MIN, js: COL_MIN } as Widths;
  if (expanded.length === 0) return out;

  const reserved = (CODE_KEYS.length - expanded.length) * COL_MIN;
  const avail = Math.max(expanded.length * COL_MIN, inner - reserved);
  const sum = expanded.reduce((s, k) => s + widths[k], 0) || expanded.length;

  let used = 0;
  expanded.forEach((k, i) => {
    if (i === expanded.length - 1) {
      out[k] = clampCol(avail - used);
    } else {
      const w = clampCol((widths[k] / sum) * avail);
      out[k] = w;
      used += w;
    }
  });
  return out;
}
