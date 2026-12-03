// ImageGallery JSON-LD for a gallery binding (GALLERY-01 / ADR-0021, PRD AC-7).
//
// The Tailor-only win: a gallery emits valid schema.org structured data so an
// answer engine can cite the page's imagery. Mirrors feed-jsonld.ts exactly — the
// JSON-LD is derived from the SAME binding the visible markup renders from
// (gallery-render.ts), so the human HTML and the machine data CANNOT drift (PQ-5
// parity). Emitted as <script type="application/ld+json"> by PageView.
//
// SAFETY: the serialized JSON has `<` escaped to `<` so an author value
// containing `</script>` or `<!--` cannot break out of the <script> element —
// identical guard to feed-jsonld.

import type { components } from "./api/types.gen";
import { serializeJsonLd } from "./jsonld/serialize";

type GalleryBinding = components["schemas"]["GalleryBinding"];

interface ImageObjectNode {
  "@type": "ImageObject";
  contentUrl?: string;
  name?: string;
  caption?: string;
  keywords?: string;
}

function omitEmpty(node: ImageObjectNode): ImageObjectNode {
  // Drop empty/null fields so the structured data never asserts a blank value.
  return Object.fromEntries(
    Object.entries(node).filter(([, v]) => v != null && v !== ""),
  ) as ImageObjectNode;
}

// Absolute contentUrl when we know the origin (Rich Results prefers absolute);
// fall back to the same-origin relative path. The serve route resolves a bare uuid.
function mediaUrl(mediaId: string, origin: string | null): string {
  const path = `/api/media/${encodeURIComponent(mediaId)}`;
  return origin ? `${origin}${path}` : path;
}

/**
 * Build an `ImageGallery` doc for one binding as a `<script>`-safe JSON string —
 * or null when the gallery has no items (emit nothing rather than an empty
 * gallery, so the page never claims content it doesn't have).
 */
export function imageGalleryJsonLd(
  g: GalleryBinding,
  origin: string | null = null,
): string | null {
  const items = Array.isArray(g.items) ? g.items : [];
  if (items.length === 0) return null;

  const doc: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "ImageGallery",
    associatedMedia: items.map((it) =>
      omitEmpty({
        "@type": "ImageObject",
        contentUrl: mediaUrl(it.media_id, origin),
        name: it.alt ?? undefined, // ImageObject name = the content description (alt)
        caption: it.caption ?? undefined, // the editorial overlay
        keywords:
          it.keywords && it.keywords.length ? it.keywords.join(", ") : undefined,
      }),
    ),
  };
  const title = (g.title ?? "").trim();
  if (title) doc.name = title;

  return serializeJsonLd(doc);
}
