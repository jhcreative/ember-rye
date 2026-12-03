import { DragHandle } from "../primitives";
import { BAND_LABEL, DEFAULT_COLUMN, MIN_COLUMN, bandForWidth, type FloatBand } from "./SectionEditor";

// WidthHandle (AC-11) — the discoverable handle on the block-stack frame's right edge.
// There is ONE handle for the whole page (BlockStack owns it): dragging narrows the
// shared --tlr-col-width LIVE so EVERY section recomposes together, exactly as the
// published page behaves (all sections share the page width — John, 2026-06-25). It is
// now a thin wrapper over the shared `DragHandle` primitive (instance 1): the host owns
// the measure (BlockStack tracks the frame room via its ResizeObserver and passes it as
// `max`), and this only supplies the Section-specific labels, band readout, and the
// Home/End targets (Home → narrow stop, End → the DEFAULT_COLUMN content column, NOT `max`). The
// `.tlr-sec-width-handle` class positions it as the absolute full-height right-edge rail.
export function WidthHandle({
  width,
  band,
  onResize,
  max,
}: {
  width: number;
  band: FloatBand;
  onResize: (w: number) => void;
  max: number;
}) {
  return (
    <DragHandle
      className="tlr-sec-width-handle"
      value={width}
      min={MIN_COLUMN}
      max={max}
      onChange={onResize}
      ariaLabel="Drag to preview narrower screens"
      homeValue={MIN_COLUMN}
      endValue={DEFAULT_COLUMN}
      step={10}
      shiftStep={50}
      // 2× pointer gain: the column is CENTRED, so its right edge moves half the width
      // change — 2× pins the edge (and this handle) to the cursor (John, 2026-06-26).
      gain={2}
      ariaValueText={(w) => `${Math.round(w)} pixels — ${BAND_LABEL[band]} layout`}
      // The live width·device rides the stitched rail itself (John, 2026-07-03) — the
      // handle describes what it does, and the top-right badge retires.
      readout={(w) => `${Math.round(w)}px · ${BAND_LABEL[bandForWidth(w)]}`}
    />
  );
}
