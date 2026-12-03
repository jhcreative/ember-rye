import { Label, Segmented, type SegmentedOption } from "./primitives";
import type { GridAspect } from "../lib/grid-aspect";

// BACKLOG-0499 — the crop an image grid or a pillar's cards take. Four choices, so a
// Segmented beside its neighbours (PQ-18, PQ-27), written as the ratios a photographer says.
// One control for both surfaces, so the gallery's Aspect and the pillar's Cards read alike.
const ASPECT_OPTIONS: SegmentedOption<GridAspect>[] = [
  { value: "4:3", label: "4:3" },
  { value: "4:5", label: "4:5" },
  { value: "1:1", label: "1:1" },
  { value: "16:9", label: "16:9" },
];

export function AspectToggle({
  label,
  name,
  value,
  onChange,
}: {
  /** The visible label above the control. */
  label: string;
  /** The control's accessible name, which says what it crops. */
  name: string;
  value: GridAspect;
  onChange: (v: GridAspect) => void;
}) {
  return (
    <div className="tlr-admin-field-stack">
      <Label>{label}</Label>
      <Segmented
        label={name}
        hideLabel
        options={ASPECT_OPTIONS}
        value={value}
        onChange={onChange}
      />
    </div>
  );
}
