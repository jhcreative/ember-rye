import { HERO_PHOTO_REVEAL_INLINE, type HeroPhoto } from "../../lib/hero-photo";

// BACKLOG-0594 — the photo hero's two pieces outside the hero's own markup (lib/hero-photo.ts says
// why each exists). Rendered by page-view only when the server sent a preview; otherwise the page
// keeps its old single-rung preload and nothing here is emitted.

/** One preload per rung (React hoists them into <head>) and the rung rules. The preload's `media`
 *  and the rule's @media are the same string, so exactly one rung is fetched, once. */
export function HeroPhotoHead({ photo }: { photo: HeroPhoto }) {
  return (
    <>
      {photo.preloads.map((p) => (
        <link
          key={p.href}
          rel="preload"
          as="image"
          href={p.href}
          media={p.media}
          fetchPriority="high"
        />
      ))}
      <style data-tlr-hero-photo="">{photo.css}</style>
    </>
  );
}

/** The reveal, at parse time, right after the hero: the earliest moment its layer exists. */
export function HeroPhotoReveal({ nonce }: { nonce: string }) {
  return (
    <script
      nonce={nonce}
      data-tlr-hero-reveal=""
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: HERO_PHOTO_REVEAL_INLINE }}
    />
  );
}
