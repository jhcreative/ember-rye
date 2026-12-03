// The video gallery's server render (BACKLOG-0393). Each test pins one clause of the plan's §2, so
// a later change that breaks one fails here by name. The browser behaviour (rail, lightbox,
// network) is pinned by e2e/video-gallery.spec.ts; this file pins the markup the browser gets.

import { describe, expect, it } from "vitest";

import { renderVideoGallery } from "./video-gallery-render";

const ID = "dQw4w9WgXcQ";
const ID2 = "TLR-DEMO-02";
const MID = "3cdd055a-1400-4574-91ba-38fcae0b1d5e";
const GMID = "3cdd055a-1400-4574-91ba-38fcae0b1d5f";

type Gallery = Parameters<typeof renderVideoGallery>[0];
const film = (extra: Record<string, unknown> = {}) => ({ youtube_id: ID, ...extra });
const gallery = (extra: Partial<Gallery> = {}): Gallery =>
  ({ type: "video_gallery", aspect: "16:9", items: [film(), film({ youtube_id: ID2 })], ...extra }) as Gallery;

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("renderVideoGallery — rest is a facade (AC-1)", () => {
  it("emits no iframe, no script and no player host", () => {
    const html = renderVideoGallery(gallery());
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("youtube-nocookie");
    expect(html).not.toMatch(/youtube\.com/);
  });

  it("one ADR-0112 play button per film, carrying the id and naming the film", () => {
    const html = renderVideoGallery(gallery({ items: [film({ title: "Tailor <Publishing>" }), film({ youtube_id: ID2 })] }));
    expect(count(html, `class="tlr-video-play"`)).toBe(2);
    expect(html).toContain(`data-youtube-id="${ID}"`);
    expect(html).toContain(`data-youtube-id="${ID2}"`);
    expect(html).toContain(`aria-label="Play video: Tailor &lt;Publishing&gt;"`);
    expect(html).toContain(`aria-label="Play video"`); // an untitled film still has a name
    expect(count(html, `aria-haspopup="dialog"`)).toBe(2); // in a gallery the press opens the lightbox
    expect(count(html, `class="tlr-video-frame"`)).toBe(2);
    expect(count(html, `class="tlr-video-play-glyph"`)).toBe(2);
  });
});

describe("renderVideoGallery — the shared rail (AC-2)", () => {
  it("rides sliderRail: the arrows are server-rendered and born hidden", () => {
    const html = renderVideoGallery(gallery());
    expect(html).toContain(`<div class="tlr-slider">`);
    expect(html).toContain(`class="tlr-slider-arrow tlr-slider-arrow--prev is-hidden" aria-label="Previous films"`);
    expect(html).toContain(`class="tlr-slider-arrow tlr-slider-arrow--next is-hidden" aria-label="Next films"`);
  });

  it("the track is a list, so every film stays a listitem", () => {
    const html = renderVideoGallery(gallery());
    expect(html).toMatch(/<ul class="tlr-video-gallery-track tlr-slider-track"[^>]*>/);
    expect(count(html, `<li class="tlr-video-gallery-item">`)).toBe(2);
  });
});

describe("renderVideoGallery — one aspect per gallery (AC-3)", () => {
  it("states its aspect once, on the section; 16:9 by default", () => {
    expect(renderVideoGallery(gallery())).toContain(`data-aspect="16:9"`);
    expect(renderVideoGallery(gallery({ aspect: "9:16" }))).toContain(`data-aspect="9:16"`);
    expect(renderVideoGallery(gallery({ aspect: undefined }))).toContain(`data-aspect="16:9"`);
  });
});

describe("renderVideoGallery — covers: each, then all, then the honest fallback", () => {
  it("a film's own cover wins over the gallery's", () => {
    const html = renderVideoGallery(
      gallery({ cover_media_id: GMID, items: [film({ cover_media_id: MID }), film({ youtube_id: ID2 })] }),
    );
    const [first, second] = html.split(`<li class="tlr-video-gallery-item">`).slice(1);
    expect(first).toContain(`/api/media/${MID}?w=`);
    expect(first).not.toContain(GMID);
    expect(second).toContain(`/api/media/${GMID}?w=`); // the gallery-wide cover fills the rest
  });

  it("16:9 covers ride the player's rungs, sized for the frame", () => {
    const html = renderVideoGallery(gallery({ cover_media_id: MID }));
    expect(html).toContain(`/api/media/${MID}?w=600 600w, /api/media/${MID}?w=900 900w, /api/media/${MID}?w=1600 1600w`);
    expect(html).toContain(`sizes="(max-width: 640px) 86vw, 480px"`);
    expect(html).toContain(`width="1600" height="900"`);
    expect(html).not.toContain("i.ytimg.com"); // with covers, no third party at rest
  });

  it("9:16 covers take the narrow rungs, sized for the frame", () => {
    const html = renderVideoGallery(gallery({ aspect: "9:16", cover_media_id: MID }));
    expect(html).toContain(`/api/media/${MID}?w=300 300w, /api/media/${MID}?w=600 600w, /api/media/${MID}?w=900 900w`);
    expect(html).toContain(`sizes="(max-width: 640px) 50vw, 240px"`);
    expect(html).toContain(`width="900" height="1600"`);
  });

  it("16:9 without any cover falls back to YouTube's poster (ADR-0035)", () => {
    const html = renderVideoGallery(gallery());
    expect(html).toContain(`src="https://i.ytimg.com/vi/${ID}/hqdefault.jpg"`);
  });

  it("9:16 without any cover is a black stage with the title — never a cropped 4:3 thumbnail", () => {
    const html = renderVideoGallery(
      gallery({ aspect: "9:16", items: [film({ title: "Tailor Editing" }), film({ youtube_id: ID2 })] }),
    );
    expect(html).not.toContain("i.ytimg.com");
    expect(html).not.toContain("<img");
    expect(html).toContain(`<span class="tlr-video-gallery-stage-title" aria-hidden="true">Tailor Editing</span>`);
    // the untitled film is a bare black stage and the chip, no empty title node
    expect(count(html, "tlr-video-gallery-stage-title")).toBe(1);
  });
});

describe("renderVideoGallery — title and caption, the media vocabulary", () => {
  // 0393 cold review L-5: the section and the list carried the same aria-label, so the rail was
  // named twice, and two untitled galleries were two regions both called "Video gallery".
  it("the gallery title is an h2 that names the region; the list is the films", () => {
    const titled = renderVideoGallery(gallery({ title: "The DEMO series" }), 2);
    expect(titled).toContain(
      `<section class="tlr-video-gallery" data-aspect="16:9" aria-labelledby="tlr-video-gallery-2-title">` +
        `<h2 class="tlr-video-gallery-title" id="tlr-video-gallery-2-title">The DEMO series</h2>`,
    );
    expect(titled).toContain(`<ul class="tlr-video-gallery-track tlr-slider-track" aria-label="Films">`);
    expect(titled).not.toContain(`aria-label="The DEMO series"`);
  });

  it("untitled, the gallery is no landmark: one named list, no duplicate region", () => {
    const bare = renderVideoGallery(gallery());
    expect(bare).not.toContain("<h2");
    expect(bare).toContain(`<section class="tlr-video-gallery" data-aspect="16:9"><div`);
    expect(bare).not.toMatch(/<section[^>]*aria-label/);
    expect(bare).toContain(`aria-label="Films"`);
  });

  it("a film's title and caption sit under its frame, escaped, only when set", () => {
    const html = renderVideoGallery(
      gallery({ items: [film({ title: "A & B", caption: "<b>one</b> take" }), film({ youtube_id: ID2 })] }),
    );
    expect(html).toContain(
      `<figcaption class="tlr-video-gallery-caption"><span class="tlr-video-gallery-film">A &amp; B</span>` +
        `<span class="tlr-video-gallery-note">&lt;b&gt;one&lt;/b&gt; take</span></figcaption>`,
    );
    expect(count(html, "<figcaption")).toBe(1); // the untitled, uncaptioned film has none
  });
});

describe("renderVideoGallery — honesty and safety", () => {
  it("renders nothing for a gallery with no playable film (PQ-5)", () => {
    expect(renderVideoGallery(gallery({ items: [] }))).toBe("");
    expect(renderVideoGallery(gallery({ items: [film({ youtube_id: "" }), film({ youtube_id: "nope" })] }))).toBe("");
  });

  it("drops a film whose id is not the bounded shape, keeps the rest", () => {
    const html = renderVideoGallery(gallery({ items: [film({ youtube_id: `x" onload="` }), film()] }));
    expect(count(html, `class="tlr-video-play"`)).toBe(1);
    expect(html).not.toContain("onload");
  });

  it("a hostile cover id cannot leave its attribute", () => {
    const html = renderVideoGallery(gallery({ cover_media_id: `x" onerror="alert(1)` }));
    expect(html).not.toContain(`" onerror="`);
  });
});

// BACKLOG-0433 — the grid layout: the same films, a wrapping list, no rail.
describe("renderVideoGallery — the grid (BACKLOG-0433)", () => {
  it("a grid is a <ul class=tlr-video-gallery-grid> with no slider controls", () => {
    const html = renderVideoGallery(gallery({ layout: "grid" }));
    expect(html).toContain(`data-layout="grid"`);
    expect(html).toContain(`<ul class="tlr-video-gallery-grid" aria-label="Films">`);
    expect(html).not.toContain("tlr-slider");
    expect(html).not.toContain("tlr-video-gallery-track");
    expect(html).not.toContain("Next films");
  });

  it("every film is still a lightbox trigger, the same facade as on the rail", () => {
    const grid = renderVideoGallery(gallery({ layout: "grid" }));
    const rail = renderVideoGallery(gallery());
    expect(count(grid, `aria-haspopup="dialog"`)).toBe(2);
    const films = (html: string) => html.slice(html.indexOf("<li"), html.lastIndexOf("</li>") + 5);
    expect(films(grid)).toBe(films(rail)); // the frames themselves are byte-identical
  });

  it("absent or slide is the rail, as before", () => {
    for (const g of [gallery(), gallery({ layout: "slide" }), gallery({ layout: null })]) {
      const html = renderVideoGallery(g);
      expect(html).toContain("tlr-video-gallery-track tlr-slider-track");
      expect(html).not.toContain("data-layout");
    }
  });
});
