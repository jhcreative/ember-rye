// BACKLOG-0317 — what a gallery save may honestly say. `galleryRowsToBindings` prunes work that
// isn't finished (no valid name, no images, an image without alt), so a successful PUT can store
// less than the screen shows. "Saved" is only true when nothing on screen was left out.

import {
  isCompleteGalleryItem,
  isNamedGalleryRow,
  type GalleryCompletenessRow,
} from "./gallery-completeness";

type Binding = Record<string, unknown> & { name?: unknown; items?: unknown };

export type GallerySaveAck =
  | { kind: "saved" }
  | { kind: "noop" }
  | { kind: "held"; message: string };

type HeldReason = { reason: "name" | "images" | "alt"; label: string; missing: number };

// Every word the author reads about a held gallery save. Proposed copy; Lisa finalises (BP-4).
export const GALLERY_SAVE_COPY = {
  altOne: (n: number, label: string) =>
    `Not saved yet — add alt text to ${n} ${n === 1 ? "image" : "images"} in ${label}.`,
  altMany: (n: number, galleries: number) =>
    `Not saved yet — add alt text to ${n} images in ${galleries} galleries.`,
  nameOne: (label: string) => `Not saved yet — ${label} needs a name.`,
  nameMany: (galleries: number) => `Not saved yet — ${galleries} galleries need a name.`,
  imagesOne: (label: string) => `Not saved yet — add images to ${label}.`,
  imagesMany: (galleries: number) => `Not saved yet — add images to ${galleries} galleries.`,
  mixed: (galleries: number) =>
    `Not saved yet — ${galleries} galleries still need a name, images or alt text.`,
};

export function galleryDisplayLabel(g: { name?: string; title?: string }, index: number): string {
  const label = (g.name ?? "").trim() || `Gallery ${index + 1}`;
  return (g.title ?? "").trim() || label.replace(/\b\w/g, (c) => c.toUpperCase());
}

function heldRows(rows: GalleryCompletenessRow[], sent: Binding[]): HeldReason[] {
  const out: HeldReason[] = [];
  rows.forEach((row, i) => {
    const label = galleryDisplayLabel(row, i);
    const stored = sent.find((b) => b.name === (row.name ?? "").trim());
    const onScreen = (row.items ?? []).length;
    if (stored) {
      const kept = Array.isArray(stored.items) ? stored.items.length : 0;
      if (onScreen > kept) out.push({ reason: "alt", label, missing: onScreen - kept });
    } else if (!isNamedGalleryRow(row)) {
      out.push({ reason: "name", label, missing: 0 });
    } else if (onScreen === 0) {
      out.push({ reason: "images", label, missing: 0 });
    } else {
      out.push({ reason: "alt", label, missing: onScreen });
    }
  });
  return out;
}

function heldMessage(held: HeldReason[]): string {
  const c = GALLERY_SAVE_COPY;
  const reasons = new Set(held.map((h) => h.reason));
  if (reasons.size > 1) return c.mixed(held.length);
  const [only] = reasons;
  if (only === "alt") {
    const total = held.reduce((sum, h) => sum + h.missing, 0);
    return held.length === 1 ? c.altOne(total, held[0].label) : c.altMany(total, held.length);
  }
  if (only === "name") return held.length === 1 ? c.nameOne(held[0].label) : c.nameMany(held.length);
  return held.length === 1 ? c.imagesOne(held[0].label) : c.imagesMany(held.length);
}

export function gallerySaveAck(
  rowsOnScreen: GalleryCompletenessRow[],
  bindingsSent: Binding[],
  bindingsBefore: Binding[],
): GallerySaveAck {
  const held = heldRows(rowsOnScreen, bindingsSent);
  if (held.length > 0) return { kind: "held", message: heldMessage(held) };
  if (JSON.stringify(bindingsSent) === JSON.stringify(bindingsBefore)) return { kind: "noop" };
  return { kind: "saved" };
}

export function storedGalleryRows<R extends GalleryCompletenessRow>(rows: R[]): R[] {
  return rows
    .filter(isNamedGalleryRow)
    .map((g) => ({ ...g, items: g.items.filter(isCompleteGalleryItem) }))
    .filter((g) => g.items.length > 0);
}
