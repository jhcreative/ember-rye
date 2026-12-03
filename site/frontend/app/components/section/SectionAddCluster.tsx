import type { ContentKind } from "../../lib/section/section-model";

// The foot add-cluster — glued just BELOW the frame, not inside it (John, 2026-07-03): branded
// text buttons in the utility voice (RC), centred. Each inserts at the active position; + Image
// disappears once the single image slot fills. Split out of SectionEditor.tsx (BACKLOG-0340)
// when `offers` arrived: the same surface edits a callout's body (+ Paragraph, + List) and a
// table cell (nothing — a cell is one run list), so which buttons show is the caller's choice.
// At most five, ever (PQ-27). With nothing to offer, nothing renders.
export function SectionAddCluster({
  offers,
  showImage,
  onAdd,
  onImage,
}: {
  offers: readonly ContentKind[];
  showImage: boolean;
  onAdd: (kind: ContentKind) => void;
  onImage: () => void;
}) {
  if (offers.length === 0 && !showImage) return null;
  const has = (k: ContentKind) => offers.includes(k);
  const add = (kind: ContentKind, label: string) => (
    <button
      type="button"
      className="tlr-sec-add"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => onAdd(kind)}
    >
      {label}
    </button>
  );
  return (
    <div className="tlr-sec-add-cluster" contentEditable={false}>
      {has("h3") ? add("h3", "+ Subheading") : null}
      {has("p") ? add("p", "+ Paragraph") : null}
      {/* + List sits beside + Paragraph, the other way to write body copy, rather than beside
          + CTA (a destination) or + Image (a medium). Numbered is the list rail's switch. */}
      {has("ul") ? add("ul", "+ List") : null}
      {showImage ? (
        <button
          type="button"
          className="tlr-sec-add"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onImage}
        >
          + Image
        </button>
      ) : null}
      {/* "Go", not just "CTA" (John, 2026-08-12). It pairs with the block picker's "CTA Stay":
          both are calls to action, and the ONE thing an author needs to choose between them is
          what happens to the reader — this one sends them somewhere, the panel trigger keeps
          them on the page. Naming the outcome is cheaper than explaining it in a hint. */}
      {has("cta") ? add("cta", "+ CTA Go") : null}
    </div>
  );
}
