// The lightbox trigger's accessible name — the one place its wording lives (BP-4, Lisa).
//
// WCAG 2.5.3 label-in-name: the name STARTS with what a sighted reader sees on the image —
// the caption overlay, else the alt — and then says what activating it does. Shared by the
// server-rendered <button> (gallery-render) and the linked item's <a> (gallery-enhance).

export const ZOOM_TRIGGER_ACTION = "open larger view";

export function zoomTriggerLabel(
  caption: string,
  alt: string,
  ordinal: number,
  total: number,
): string {
  const subject = caption.trim() || alt.trim() || `Image ${ordinal} of ${total}`;
  return `${subject}, ${ZOOM_TRIGGER_ACTION}`;
}
