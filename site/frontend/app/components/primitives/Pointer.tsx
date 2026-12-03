import styles from "./Pointer.module.scss";
import { POINTER_PATH, type PointerDirection } from "../../lib/pointer-svg";

// Re-exported so existing imports (`./Pointer`) keep working; the type + the path now live
// in lib/pointer-svg — the single source shared with the vanilla-DOM gallery enhancer.
export type { PointerDirection };

// Pointer — a single non-equilateral (isosceles) triangle that ROTATES to face a
// direction. The SAME mark turns, so the user learns one signifier (ADR-0019):
//   • left / right  → back / forward   (horizontal transition)
//   • up / down     → open / close     (accordion / dropdown disclosure)
//
// DECORATIVE BY CONSTRUCTION (aria-hidden): the meaning lives on the HOST control,
// not the glyph — `aria-expanded` for open/close, `aria-label` for back/forward.
// The pointer is a signifier, not the affordance. Rotation is transform-only (GPU-
// composited) on the motion token; `prefers-reduced-motion` snaps (BP-5 / PQ-6).
// `currentColor` + a 1em box, so it sizes and colours from the host text.
interface PointerProps {
  /** One of the four cardinal facings (the common case). Omit when using `angle`. */
  direction?: PointerDirection;
  /** Explicit rotation in degrees from the right-pointing base — for off-axis facings
   *  the four directions don't cover (e.g. the up-right "view ↗" at -45). Overrides
   *  `direction`. */
  angle?: number;
  className?: string;
}

export function Pointer({ direction, angle, className }: PointerProps) {
  const useAngle = angle != null;
  const cls = [
    styles.pointer,
    useAngle ? null : direction ? styles[direction] : null,
    className,
  ]
    .filter(Boolean)
    .join(" ");
  // An explicit angle is an inline transform (it wins over the per-direction class).
  const style = useAngle ? { transform: `rotate(${angle}deg)` } : undefined;
  return (
    <svg className={cls} style={style} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {/* Base shape points RIGHT; centroid at (8,8) so every rotation turns about
          the centre. Non-equilateral (nose 9 wide, base 7.74 tall) so direction is
          unambiguous — the base is fattened from the original 6 for legibility, and
          the glyph box is scaled up (Pointer.module.scss). */}
      <path d={POINTER_PATH} fill="currentColor" />
    </svg>
  );
}
