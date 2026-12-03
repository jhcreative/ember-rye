import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";

import { Button } from "./Button";
import { DeleteButton } from "./DeleteButton";
import { Label } from "./Label";
import styles from "./ImageControl.module.scss";

// ImageControl — the ONE surface for choosing an image in the editor (John, 2026-07-29).
//
// It had grown three times: the page COVER, the Image Hero's image, and the Text Hero's
// background. Same job, same gestures, three implementations — and they had already
// drifted into three different vocabularies ("Change image" / "Change background image",
// "Remove cover" / "Clear background image", a text link here and a trash there). This is
// the extraction: one component, and the vocabulary is settled in one place.
//
// The shape, in both states:
//   EMPTY  — a single link, "Add {noun}", plus an optional hint.
//   FILLED — the preview frame(s), with the actions stacked BESIDE them: "Change", an
//            optional "Auto-centre", and the quiet trash.
//
// Frames are TRUE-TO-FINAL: each one is a crop the site actually renders, so an author is
// never shown a framing that will not ship (PQ-5). The `focal` frame is the interactive
// one — click or arrow-key to mark the point the crop keeps.

export interface ImageControlFrame {
  /** Caption above the frame. Omit for a single-frame control, where the host's own
   *  field Label already names it and a second label would just repeat it. */
  label?: string;
  /** `wide` = the 16:9 landscape rendition; `tall` = the 4:5 portrait crop (hero mobile);
   *  `card` = the 4:3 pillar-card cover crop. `tall` and `card` diverged 2026-08-16 — see
   *  `.tlr-hero-preview-frame--card` in app.scss. `footer` = the site footer's band, under
   *  its scrim (BACKLOG-0511). */
  variant: "wide" | "tall" | "card" | "footer";
  /** The focal-picker frame. At most one — the focal point is a single value. */
  focal?: boolean;
}

export interface ImageControlProps {
  /** Author-facing name, lower case — "cover image", "background image", "hero image". */
  noun: string;
  /** The frames to show, in order. One for a cover; two for a hero. */
  frames: ImageControlFrame[];
  /** Resolved preview URL, or null for the empty state. */
  previewUrl: string | null;
  /** Focal point as 0..1 fractions (0.5/0.5 = auto-centre). */
  focalX: number;
  focalY: number;
  /** True once the author has set a focal point — reveals "Auto-centre". */
  focalSet: boolean;
  onPick: () => void;
  onClear: () => void;
  onFocalClick?: (e: ReactMouseEvent<HTMLButtonElement>) => void;
  /** Arrow-nudge + Home. Without it the focal point is mouse-only (PQ-10). */
  onFocalKeyDown?: (e: ReactKeyboardEvent<HTMLButtonElement>) => void;
  onFocalReset?: () => void;
  /**
   * Where the actions sit relative to the frames. `beside` (default) suits a SINGLE narrow
   * frame — the cover — where a column of links underneath reads as the next field down.
   * `below` suits a multi-frame control: two hero previews plus an action column is wider
   * than the field beside it can afford, and the row it lives in has its own right edge to
   * respect. Same controls, same words, placed for the shape.
   */
  actionsPlacement?: "beside" | "below";
  /** Shown under the empty state — e.g. the cover's fallback rule (honest, PQ-5). */
  emptyHint?: React.ReactNode;
}

export function ImageControl({
  noun,
  frames,
  previewUrl,
  focalX,
  focalY,
  focalSet,
  onPick,
  onClear,
  onFocalClick,
  onFocalKeyDown,
  onFocalReset,
  actionsPlacement = "beside",
  emptyHint,
}: ImageControlProps) {
  if (!previewUrl) {
    return (
      <div className={styles.empty}>
        <Button variant="text" className="tlr-view-link tlr-hero-cta" onClick={onPick}>
          {`Add ${noun}`}
        </Button>
        {emptyHint}
      </div>
    );
  }

  return (
    <div className={`${styles.control} ${styles[actionsPlacement]}`}>
      <div className={styles.frames}>
        {frames.map((f, i) => (
          <div className={styles.frame} key={f.label ?? i}>
            {f.label ? <Label>{f.label}</Label> : null}
            {f.focal ? (
              // The focal picker: click OR arrow-nudge marks the point the crop keeps, the
              // preview re-centres on it (background-position), and the dot shows the
              // choice. Auto-centre until the author acts.
              <button
                type="button"
                className={`tlr-hero-preview-frame tlr-hero-preview-frame--${f.variant} tlr-hero-focal tlr-image-control-frame`}
                style={{
                  backgroundImage: `url("${previewUrl}")`,
                  backgroundPosition: `${focalX * 100}% ${focalY * 100}%`,
                }}
                onClick={onFocalClick}
                onKeyDown={onFocalKeyDown}
                aria-label={`Set the focal point for the ${noun} — click, or use the arrow keys`}
              >
                <span
                  className="tlr-hero-focal-dot"
                  style={{ left: `${focalX * 100}%`, top: `${focalY * 100}%` }}
                  aria-hidden="true"
                />
              </button>
            ) : (
              <div
                className={`tlr-hero-preview-frame tlr-hero-preview-frame--${f.variant} tlr-image-control-frame`}
                style={{ backgroundImage: `url("${previewUrl}")` }}
              />
            )}
          </div>
        ))}
      </div>

      {/* Beside the frames, not under them: these actions belong to the image, and a
          column of links below a portrait crop reads as the next field down. Top-aligned
          (PQ-13 — flow from the start, never centred against a tall crop). */}
      <div className={styles.actions}>
        {/* CHANGE AND REMOVE ARE ONE PAIR, on one line (John, 2026-08-04). They are the two
            things you can do to the image that is already there — replace it or take it
            away — so they read as a pair and align on a single centre line. Auto-centre is
            not one of them: it acts on the FOCAL POINT, not on the image, and it comes and
            goes with `focalSet`, so it follows the pair rather than sitting inside it.
            NB the Change button carries NO `tlr-hero-cta` here: that class is only
            `align-self: flex-start`, which pinned it to the top of this centred row while
            the trash's 44px touch target centred — the hero's misalignment, exactly. In a
            column the flex-start is what `.actions` already does, so nothing is lost. */}
        <div className={styles.pair}>
          <Button variant="text" className="tlr-view-link" onClick={onPick}>
            Change
          </Button>
          {/* The quiet trash: neutral at rest, danger red on approach — the same signifier
              the block stack and the gallery summary give the same act. The text is gone;
              the accessible name is not. */}
          <DeleteButton
            label={`Remove ${noun}`}
            className={styles.remove}
            onClick={onClear}
          />
        </div>
        {focalSet && onFocalReset ? (
          <Button variant="text" className="tlr-view-link" onClick={onFocalReset}>
            Auto-centre
          </Button>
        ) : null}
      </div>
    </div>
  );
}
