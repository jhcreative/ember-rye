import type { ReactNode } from "react";

import { Badge } from "./Badge";
import { DeleteButton } from "./DeleteButton";
import { Pointer } from "./Pointer";
import styles from "./GallerySummary.module.scss";

// GallerySummary — the reusable gallery "summary" media object (John, 2026-07-10): cover
// image, then a two-row meta column (name + disclosure caret / count stat + layout badge),
// with an optional remove pinned top-right. Borderless — the host owns the box, so the same
// composition drops into the overview accordion head, a content-tab preview, etc.
//
// The caret + toggle behaviour appear only when `onToggle` is given (a read-only host omits
// it); the remove only when `onRemove` is given; the badge only when `layout` is given.

export interface GallerySummaryProps {
  /** The gallery's cover — its first placed image (media UUID), or null for a placeholder. */
  coverMediaId: string | null;
  /** The display title (already resolved: display title, else Title-Cased name). */
  title: string;
  /** Image count → the "N IMAGES" stat. */
  count: number;
  /** Layout mode → the read-only badge ("Grid" / "Slides"). Omit to hide the badge. */
  layout?: string;
  /** Disclosure state — caret faces up when open, down when closed. */
  open?: boolean;
  /** When given, the title becomes a disclosure button (adds the caret + a11y wiring). */
  onToggle?: () => void;
  /** id of the region the toggle controls (aria-controls). */
  bodyId?: string;
  /** When given, a quiet/red-hover remove trash pins to the top-right. */
  onRemove?: () => void;
  /** aria-label for the remove control (defaults to a sensible gallery label). */
  removeLabel?: string;
  /** An optional trailing action on the title row (right-aligned) — e.g. a "Replace" link on
   *  a placed gallery block (John, 2026-07-10). Sits beside the title, before the remove. */
  action?: ReactNode;
}

// Map the stored layout value to its badge label. Unknown values pass through capitalised —
// the CSS uppercases either way, so this only needs to be human-readable.
function layoutLabel(layout: string): string {
  if (layout === "grid") return "Grid";
  if (layout === "slide") return "Slides";
  if (layout === "logos") return "Logos";
  return layout;
}

export function GallerySummary({
  coverMediaId,
  title,
  count,
  layout,
  open,
  onToggle,
  bodyId,
  onRemove,
  removeLabel = "Remove gallery",
  action,
}: GallerySummaryProps) {
  const countLabel = (
    <span className={styles.count} aria-hidden="true">
      <span className={styles.countNum}>{count}</span>
      <span className={styles.countLabel}>Image{count === 1 ? "" : "s"}</span>
    </span>
  );

  return (
    <div className={styles.summary}>
      <span className={styles.cover}>
        {coverMediaId ? (
          <img className={styles.thumb} src={`/api/media/${coverMediaId}?w=300`} alt="" />
        ) : (
          <span className={styles.empty}>No images</span>
        )}
      </span>

      <div className={styles.meta}>
        <div className={styles.metaTop}>
          {onToggle ? (
            <button
              type="button"
              className={styles.title}
              aria-expanded={open}
              aria-controls={bodyId}
              aria-label={`${title}, ${count} image${count === 1 ? "" : "s"}`}
              onClick={onToggle}
            >
              <span className={styles.titleText}>{title}</span>
              {/* DOWN closed, UP open — the universal disclosure (ADR-0019); the Pointer
                  transitions its rotation, so the toggle is a branded rotate. */}
              <Pointer direction={open ? "up" : "down"} className={styles.caret} />
            </button>
          ) : (
            <span className={styles.title}>
              <span className={styles.titleText}>{title}</span>
            </span>
          )}
          {action ? <span className={styles.action}>{action}</span> : null}
          {onRemove ? (
            <DeleteButton
              label={removeLabel}
              className={styles.remove}
              onClick={onRemove}
            />
          ) : null}
        </div>

        <div className={styles.metaBottom}>
          {countLabel}
          {/* The layout is reported with the shared status Badge in grey (neutral). */}
          {layout ? <Badge status="neutral">{layoutLabel(layout)}</Badge> : null}
        </div>
      </div>
    </div>
  );
}
