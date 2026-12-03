// VideoObject JSON-LD for the Video block and the video gallery (BACKLOG-0396 — AEO, Madi).
//
// An answer engine read a film on the page as a play button with an 11-character id in a data-
// attribute: it could not tell what the film is, when it went up, or which YouTube video it is.
// Each film now carries a description and an upload date (author-entered: an API lookup would
// add a third party, ADR-0035), and this module states them as schema.org's VideoObject, derived
// from the SAME block the visible markup renders from (video-render.ts, video-gallery-render.ts),
// so the human page and the machine data cannot drift (PQ-5 parity, the gallery-jsonld posture).
//
// WHAT A NODE CARRIES (Google's VideoObject: name, thumbnailUrl and uploadDate are required,
// description recommended):
//   name          the film's title — the only name the page gives it
//   description   the author's description
//   thumbnailUrl  the frame the page shows at rest: the film's cover, else the gallery's, else
//                 YouTube's hqdefault (the poster ADR-0035 already emits for a 16:9 film)
//   uploadDate    the author's day as an ISO 8601 datetime WITH an offset, at noon UTC
//                 ("2026-10-21T12:00:00+00:00"). A bare date drew Search Console's "missing a timezone" and
//                 "Invalid datetime value" on rockstarblends.com (2026-10-23). Noon UTC keeps the calendar
//                 date the same from UTC-11 to UTC+11, the convention 0454 uses for a post's date.
//   embedUrl      the YouTube player for the id: what identifies the film to an engine
//   url           (BACKLOG-0447 AC-5) the published page that features the film, when it names
//                 one that resolves: Google lists a film under the page whose main content it is
//   duration      (BACKLOG-0498) the author's length in seconds, stated in ISO 8601 ("PT4M32S")
//   hasPart       (BACKLOG-0498) one Clip per key moment: its name, its startOffset, the next
//                 moment's start (or the film's end) as its endOffset, and its `url`, this page at
//                 `?t=<s>`: the very link the moments row renders (video-timeline.ts), which the
//                 page's player answers (Google shows key moments only for a page that does)
//   transcript    (BACKLOG-0498) the text of the Section the block names by its anchor, when this
//                 page has one: schema.org's transcript is Text, so it is the words, not a link
// A film missing any of the first four emits NO node: a VideoObject without a name or a date is
// invalid, and the page never asserts structured data it cannot complete (PQ-5). The editor holds
// a film without a description or a date back from the save, so that leaves an untitled film;
// its play button is "Play video" and the page names it nowhere, so neither does this.
//
// THE ONE PREDICATE (BACKLOG-0447 AC-2). `videoObjectGaps` is the test: a film with any gap emits
// no node, and the Workbench's red flag ("No title: search engines won't list this film") calls
// the same function, so the flag and the output cannot drift. The title names the film whether
// or not the page prints it (AC-1, `show_title`), so a film can be listed with no visible caption.
//
// A gallery is an ItemList of ListItems, each `position` the film's place on the rail or grid
// (1-based, in the order the page renders), so an engine reads the films as the author ordered
// them. Null when no film qualifies: never an empty list.
//
// SAFETY: the id is re-checked against the edge's shape before it reaches a URL; every value is
// a plain string in a plain object, and `serializeJsonLd` escapes `<` so a description holding
// `</script>` cannot close the element (ADR-0041: core owns that boundary).

import type { components } from "./api/types.gen";
import type { FeaturedResolver } from "./featured-page";
import { serializeJsonLd } from "./jsonld/serialize";
import { responsiveSrc } from "./media-url";
import { isUploadDate } from "./section/video";
import { YOUTUBE_ID_RE } from "./youtube";
import { asSeconds, isoDuration, momentQuery, publishedMoments } from "./video-timeline";

type VideoBlock = components["schemas"]["VideoBlock"];
type VideoGalleryBlock = components["schemas"]["VideoGalleryBlock"];
type Film = components["schemas"]["VideoGalleryItem"] | VideoBlock;

export interface VideoObjectNode {
  "@type": "VideoObject";
  name: string;
  description: string;
  thumbnailUrl: string;
  uploadDate: string;
  embedUrl: string;
  url?: string;
  duration?: string;
  hasPart?: ClipNode[];
  transcript?: string;
}

export interface ClipNode {
  "@type": "Clip";
  name: string;
  startOffset: number;
  endOffset?: number;
  url: string;
}

/** Where a single Video block sits (BACKLOG-0498): this page's path, whether it is the page's first
 *  Video block (its `?t=` owner), and the transcript Section's text when the block names one. */
export type VideoPage = { path: string; first: boolean; transcript: string | null };

/** What keeps a film out of search, by the field the author fills. */
export type VideoObjectGap = "link" | "title" | "description" | "upload date";

/** The fields a film still needs before it can be a complete VideoObject, in the order the editor
 *  asks for them; empty when it is one. The ONLY completeness test (AC-2): `videoObject` uses it. */
export function videoObjectGaps(film: {
  youtube_id?: string | null;
  title?: string | null;
  description?: string | null;
  upload_date?: string | null;
}): VideoObjectGap[] {
  const gaps: VideoObjectGap[] = [];
  if (!YOUTUBE_ID_RE.test((film.youtube_id ?? "").trim())) return ["link"];
  if (!(film.title ?? "").trim()) gaps.push("title");
  if (!(film.description ?? "").trim()) gaps.push("description");
  if (!isUploadDate(film.upload_date)) gaps.push("upload date");
  return gaps;
}

/** The YouTube player for an id: the VideoObject's embedUrl and the sitemap's player_loc. */
export const youtubeEmbedUrl = (id: string) => `https://www.youtube.com/embed/${id}`;

const absolute = (path: string, origin: string | null) => (origin ? `${origin}${path}` : path);

/** One film's VideoObject, or null when it cannot be a complete one. `tall` is a 9:16 film, whose
 *  cover's largest rendition is 900 (a 16:9 cover's is 1600). */
export function videoObject(
  film: Film,
  opts: {
    galleryCover?: string | null;
    tall?: boolean;
    origin: string | null;
    featured?: FeaturedResolver;
    page?: VideoPage;
  },
): VideoObjectNode | null {
  if (videoObjectGaps(film).length > 0) return null;
  const id = film.youtube_id.trim();
  const cover = (film.cover_media_id ?? "").trim() || (opts.galleryCover ?? "").trim();
  const page = opts.featured?.(film.featured_in) ?? null;
  const node: VideoObjectNode = {
    "@type": "VideoObject",
    name: (film.title ?? "").trim(),
    description: (film.description ?? "").trim(),
    thumbnailUrl: cover
      ? absolute(responsiveSrc(cover, opts.tall ? 900 : 1600), opts.origin)
      : `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    uploadDate: `${(film.upload_date ?? "").trim()}T12:00:00+00:00`, // complete only with a valid day (isUploadDate)
    embedUrl: youtubeEmbedUrl(id),
  };
  if (page) node.url = absolute(page.href, opts.origin);
  timeline(node, film as VideoBlock, id, opts.origin, opts.page);
  return node;
}

/** BACKLOG-0498: a single Video block's length, key moments and transcript, added to its node. A
 *  gallery film carries none (the edge refuses them there), so its node is unchanged. */
function timeline(node: VideoObjectNode, block: VideoBlock, id: string, origin: string | null, page?: VideoPage) {
  const duration = asSeconds(block.duration);
  if (duration) node.duration = isoDuration(duration);
  const moments = publishedMoments(block.moments);
  if (page && moments.length > 0) {
    node.hasPart = moments.map((m, i) => {
      const end = moments[i + 1]?.seconds ?? (duration && duration > m.seconds ? duration : null);
      const url = absolute(`${page.path}${momentQuery(m.seconds, id, page.first)}`, origin);
      const clip: ClipNode = { "@type": "Clip", name: m.label, startOffset: m.seconds, url };
      if (end !== null) clip.endOffset = end;
      return clip;
    });
  }
  const transcript = (page?.transcript ?? "").trim();
  if (transcript) node.transcript = transcript;
}

/** The single Video block's VideoObject as a `<script>`-safe JSON string, or null. */
export function videoJsonLd(
  block: VideoBlock,
  origin: string | null,
  featured?: FeaturedResolver,
  page?: VideoPage,
): string | null {
  const node = videoObject(block, { origin, featured, page });
  return node ? serializeJsonLd({ "@context": "https://schema.org", ...node }) : null;
}

/** A gallery's complete films as nodes, each at its place among the films the page renders. */
function galleryNodes(
  block: VideoGalleryBlock,
  origin: string | null,
  featured?: FeaturedResolver,
): { node: VideoObjectNode; position: number }[] {
  const tall = block.aspect === "9:16";
  // The films the page renders, in its order (renderVideoGallery drops a film whose id fails).
  const films = (Array.isArray(block.items) ? block.items : []).filter((f) =>
    YOUTUBE_ID_RE.test((f?.youtube_id ?? "").trim()),
  );
  return films
    .map((f, i) => ({ node: videoObject(f, { galleryCover: block.cover_media_id, tall, origin, featured }), position: i + 1 }))
    .filter((x): x is { node: VideoObjectNode; position: number } => x.node !== null);
}

/** A video gallery's ItemList of VideoObjects as a `<script>`-safe JSON string, or null. */
export function videoGalleryJsonLd(
  block: VideoGalleryBlock,
  origin: string | null,
  featured?: FeaturedResolver,
): string | null {
  const items = galleryNodes(block, origin, featured).map(({ node, position }) => ({
    "@type": "ListItem",
    position,
    item: node,
  }));
  if (items.length === 0) return null;
  const doc: Record<string, unknown> = { "@context": "https://schema.org", "@type": "ItemList" };
  const title = (block.title ?? "").trim();
  if (title) doc.name = title;
  doc.itemListElement = items;
  return serializeJsonLd(doc);
}

/** Every VideoObject a page's blocks state, in page order: the single videos and each gallery's
 *  films. BACKLOG-0447 AC-4: the video sitemap reads this, so its entries are the JSON-LD's nodes,
 *  derived by the same `videoObject` from the same blocks (one source). */
export function pageVideoObjects(
  blocks: readonly unknown[] | null | undefined,
  origin: string | null,
  featured?: FeaturedResolver,
): VideoObjectNode[] {
  const nodes: VideoObjectNode[] = [];
  for (const b of Array.isArray(blocks) ? blocks : []) {
    const block = b as { type?: unknown };
    if (block?.type === "video") {
      const node = videoObject(block as VideoBlock, { origin, featured });
      if (node) nodes.push(node);
    } else if (block?.type === "video_gallery") {
      nodes.push(...galleryNodes(block as VideoGalleryBlock, origin, featured).map((x) => x.node));
    }
  }
  return nodes;
}
