// BACKLOG-0447 — video search indexing (Madi, AEO; Jen's red-first evidence list). AC-1: a film's
// title is its name whether or not the page prints it. AC-2: the predicate the editor's red flag
// calls is the one the JSON-LD uses. AC-3: a five-film gallery is one ItemList of five, in rail
// order. AC-5: a film names the published page that features it; the frame links there and the
// VideoObject carries it as its `url`, and a path that resolves to nothing is left out.

import { describe, expect, it } from "vitest";

import { featuredPages, featuredResolver, NO_FEATURED } from "./featured-page";
import { emptyFilm } from "./section/video-gallery";
import { emptyVideoBlock, showsTitle } from "./section/video";
import { renderVideo } from "./video-render";
import { renderVideoGallery } from "./video-gallery-render";
import {
  pageVideoObjects,
  videoGalleryJsonLd,
  videoJsonLd,
  videoObject,
  videoObjectGaps,
  youtubeEmbedUrl,
} from "./video-jsonld";

const ID = "dQw4w9WgXcQ";
const MID = "3cdd055a-1400-4574-91ba-38fcae0b1d5e";
const ORIGIN = "https://rockstarblends.com";
const told = { description: "Heather on the endocannabinoid system.", upload_date: "2026-10-16" };
const parse = (s: string | null) => JSON.parse(s ?? "null");

// The public page list, as GET /api/pages answers an anonymous visitor (published only).
const ROWS = [
  { slug: "home", title: "Home", is_home: true, parent_slug: null },
  { slug: "about", title: "About Heather", is_home: false, parent_slug: null },
  { slug: "menopause-toolkit", title: "The Menopause Toolkit", is_home: false, parent_slug: "blog" },
];
const featured = featuredResolver(featuredPages(ROWS));

describe("AC-2: the one predicate — what keeps a film out of search", () => {
  it("names each missing field, in the order the editor asks for them", () => {
    expect(videoObjectGaps({ youtube_id: ID, title: "T", ...told })).toEqual([]);
    expect(videoObjectGaps({ youtube_id: ID, ...told })).toEqual(["title"]);
    expect(videoObjectGaps({ youtube_id: ID, title: "  " })).toEqual(["title", "description", "upload date"]);
    expect(videoObjectGaps({ youtube_id: "nope", title: "T", ...told })).toEqual(["link"]);
    expect(videoObjectGaps({ youtube_id: ID, title: "T", ...told, upload_date: "2026-02-30" })).toEqual(["upload date"]);
  });

  it("a film with gaps emits no node, and one without gaps always does (the flag cannot drift)", () => {
    const films = [
      { youtube_id: ID, title: "T", ...told },
      { youtube_id: ID, ...told },
      { youtube_id: ID, title: "T", description: "D" },
      { youtube_id: ID, title: "T", upload_date: "2026-10-16" },
      { youtube_id: "x", title: "T", ...told },
    ];
    for (const film of films) {
      expect(videoObject(film, { origin: ORIGIN }) === null).toBe(videoObjectGaps(film).length > 0);
    }
  });
});

describe("AC-3: the RSB home gallery, titled — one ItemList of five, in rail order", () => {
  const ids = ["asqgwg6rw_o", "rvcf9zr-x8g", "s7oKN822LGk", "3v5caKnt7hE", "L_S4qpOznYg"];
  const block = {
    type: "video_gallery" as const,
    aspect: "9:16" as const,
    title: "Watch",
    items: ids.map((youtube_id, i) => ({
      youtube_id,
      title: `Reel ${i + 1}`,
      show_title: false, // AC-1: the names are stated, not printed
      cover_media_id: MID,
      ...told,
    })),
  };

  it("emits five VideoObjects, positions 1–5, names from the titles", () => {
    const doc = parse(videoGalleryJsonLd(block, ORIGIN));
    expect(doc["@type"]).toBe("ItemList");
    expect(doc.itemListElement).toHaveLength(5);
    expect(doc.itemListElement.map((li: { position: number }) => li.position)).toEqual([1, 2, 3, 4, 5]);
    expect(doc.itemListElement.map((li: { item: { name: string } }) => li.item.name)).toEqual(
      ids.map((_, i) => `Reel ${i + 1}`),
    );
    expect(doc.itemListElement.map((li: { item: { embedUrl: string } }) => li.item.embedUrl)).toEqual(
      ids.map(youtubeEmbedUrl),
    );
  });

  it("with the caption off the page prints no title, yet names each film on its button and cover", () => {
    const html = renderVideoGallery(block);
    expect(html).not.toContain("tlr-video-gallery-film");
    expect(html).not.toContain("<figcaption");
    expect(html).toContain('aria-label="Play video: Reel 1"');
    expect(html).toContain('alt="Reel 5"');
  });
});

describe("AC-1: Show the title under the film — the default rule", () => {
  const film = { youtube_id: ID, title: "Tailor Build", caption: "One take.", cover_media_id: MID };

  it("a stored film (no key) renders exactly as before: titled, its title prints", () => {
    expect(showsTitle(film)).toBe(true);
    const html = renderVideoGallery({ type: "video_gallery", aspect: "16:9", items: [film] });
    expect(html).toContain('<span class="tlr-video-gallery-film">Tailor Build</span>');
    expect(html).toContain('<span class="tlr-video-gallery-note">One take.</span>');
  });

  it("off: the title leaves the caption, the note stays, and the name stays on the button", () => {
    const html = renderVideoGallery({ type: "video_gallery", aspect: "16:9", items: [{ ...film, show_title: false }] });
    expect(html).not.toContain("tlr-video-gallery-film");
    expect(html).toContain('<figcaption class="tlr-video-gallery-caption"><span class="tlr-video-gallery-note">One take.</span></figcaption>');
    expect(html).toContain('aria-label="Play video: Tailor Build"');
    expect(html).toContain('alt="Tailor Build"');
  });

  it("off, with nothing else under the frame, is today's untitled frame but for the name", () => {
    const off = renderVideoGallery({ type: "video_gallery", aspect: "16:9", items: [{ ...film, caption: null, show_title: false }] });
    const untitled = renderVideoGallery({ type: "video_gallery", aspect: "16:9", items: [{ ...film, title: null, caption: null }] });
    const normalise = (s: string) =>
      s
        .replace(' aria-label="Play video: Tailor Build"', ' aria-label="Play video"')
        .replace(' data-video-title="Tailor Build"', "")
        .replace('alt="Tailor Build"', 'alt=""');
    expect(normalise(off)).toBe(untitled);
  });

  it("a film made in the editor is born with the caption off; the title still names it", () => {
    expect(emptyFilm().show_title).toBe(false);
    expect(emptyVideoBlock().show_title).toBe(false);
    expect(showsTitle({ title: "T", show_title: true })).toBe(true);
    expect(showsTitle({ title: "T", show_title: false })).toBe(false);
  });

  it("the single Video block: its h2 is the visible title, and the switch takes it away", () => {
    const base = { type: "video" as const, youtube_id: ID, title: "Founder introduction" };
    expect(renderVideo(base)).toContain('<h2 class="tlr-video-title">Founder introduction</h2>');
    const off = renderVideo({ ...base, show_title: false });
    expect(off).not.toContain("<h2");
    expect(off).toContain('aria-label="Play video: Founder introduction"');
    expect(off).toContain('alt="Founder introduction"');
  });
});

describe("AC-5: a film names the published page that features it", () => {
  const film = { youtube_id: ID, title: "Toolkit reel", cover_media_id: MID, ...told };

  it("resolves an address to the page's href and title; the home is /", () => {
    expect(featured("about")).toEqual({ path: "about", href: "/about", title: "About Heather" });
    expect(featured("blog/menopause-toolkit")).toEqual({
      path: "blog/menopause-toolkit",
      href: "/blog/menopause-toolkit",
      title: "The Menopause Toolkit",
    });
    expect(featured("home")?.href).toBe("/");
    expect(featured("gone")).toBeNull();
    expect(featured(null)).toBeNull();
    expect(NO_FEATURED("about")).toBeNull();
  });

  it("the frame gives a Watch & read link beside the play button, named by the page", () => {
    const html = renderVideoGallery(
      { type: "video_gallery", aspect: "9:16", items: [{ ...film, featured_in: "blog/menopause-toolkit" }] },
      1,
      featured,
    );
    expect(html).toContain(
      '<a class="tlr-video-watch" href="/blog/menopause-toolkit" aria-label="Watch &amp; read: The Menopause Toolkit">Watch &amp; read</a>',
    );
    // In the frame, after the play button: never inside it (a link in a button is invalid).
    expect(html.indexOf("tlr-video-watch")).toBeGreaterThan(html.indexOf("</button>"));
    expect(html.indexOf("tlr-video-watch")).toBeLessThan(html.indexOf("</div>", html.indexOf("</button>")));
  });

  it("a page that resolves to nothing is left out: no link, no url (honest-empty)", () => {
    const block = { type: "video_gallery" as const, aspect: "16:9" as const, items: [{ ...film, featured_in: "a-draft" }] };
    expect(renderVideoGallery(block, 1, featured)).not.toContain("tlr-video-watch");
    expect(parse(videoGalleryJsonLd(block, ORIGIN, featured)).itemListElement[0].item.url).toBeUndefined();
    // Without a resolver (a caller that has no page list) nothing is linked either.
    expect(renderVideoGallery({ ...block, items: [{ ...film, featured_in: "about" }] })).not.toContain("tlr-video-watch");
  });

  it("the VideoObject carries the featuring page as its url, absolute", () => {
    const node = videoObject({ ...film, featured_in: "about" }, { origin: ORIGIN, featured });
    expect(node?.url).toBe(`${ORIGIN}/about`);
    expect(videoObject(film, { origin: ORIGIN, featured })).not.toHaveProperty("url");
  });

  it("the single Video block takes it too: the link and the url", () => {
    const block = { type: "video" as const, ...film, featured_in: "about" };
    expect(renderVideo(block, featured)).toContain('href="/about" aria-label="Watch &amp; read: About Heather"');
    expect(parse(videoJsonLd(block, ORIGIN, featured)).url).toBe(`${ORIGIN}/about`);
  });

  it("escapes the page title it names", () => {
    const evil = featuredResolver(featuredPages([{ slug: "x", title: '"><script>', is_home: false, parent_slug: null }]));
    const html = renderVideo({ youtube_id: ID, featured_in: "x" }, evil);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&quot;&gt;&lt;script&gt;");
  });
});

describe("AC-4's source: a page's films as VideoObjects, from the same blocks the page renders", () => {
  it("every complete film on the page, in page order, across galleries and single videos", () => {
    const nodes = pageVideoObjects(
      [
        { type: "section" },
        { type: "video_gallery", aspect: "9:16", cover_media_id: MID, items: [{ youtube_id: ID, title: "One", ...told }, { youtube_id: "TLR-DEMO-02", title: "Untold" }] },
        { type: "video", youtube_id: "TLR-DEMO-03", title: "Two", ...told },
        { type: "video", youtube_id: "TLR-DEMO-04", ...told }, // untitled: no node
      ],
      ORIGIN,
    );
    expect(nodes.map((n) => n.name)).toEqual(["One", "Two"]);
    expect(nodes[0].thumbnailUrl).toBe(`${ORIGIN}/api/media/${MID}?w=900`); // the gallery's cover, a Short's rung
  });

  it("nothing for a page with no complete film, or no blocks", () => {
    expect(pageVideoObjects([{ type: "video", youtube_id: ID }], ORIGIN)).toEqual([]);
    expect(pageVideoObjects(undefined, ORIGIN)).toEqual([]);
  });
});
