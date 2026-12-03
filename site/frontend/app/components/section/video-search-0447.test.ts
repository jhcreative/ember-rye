// BACKLOG-0447 in the editor. AC-2 (John 2026-10-21: "we should show 'red' if video is not going to
// show up in search with current config"): the tile and the panel are red, in words, exactly when
// the film would state no VideoObject, by the predicate the JSON-LD uses; the film still saves.
// AC-1: the Title field names the film; a separate switch prints it. AC-5: Featured in is picked
// from the site's published pages, and a path that resolves to none is red.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../primitives", async (orig) => ({
  ...(await orig<typeof import("../primitives")>()),
  useImagePicker: () => async () => null,
}));

const { VideoGalleryEditor } = await import("./VideoGalleryEditor");
const { VideoFields } = await import("./VideoFields");
const { FeaturedPagesContext } = await import("./featured-pages-context");
const { filmFlag, filmHeldBackReason } = await import("../../lib/section/video-gallery");

const ID = "dQw4w9WgXcQ";
const told = { description: "How a site is built.", upload_date: "2026-10-16" };
const PAGES = [
  { path: "about", href: "/about", title: "About Heather" },
  { path: "blog/menopause-toolkit", href: "/blog/menopause-toolkit", title: "The Menopause Toolkit" },
];

const fields = (value: Record<string, unknown>, pages = PAGES) =>
  renderToStaticMarkup(
    createElement(
      FeaturedPagesContext.Provider,
      { value: pages },
      createElement(VideoFields, {
        value: { youtube_id: ID, title: null, caption: null, ...value },
        onChange: () => {},
        titlePlaceholder: "",
        captionPlaceholder: "",
        showTitleLabel: "Show the title under the film",
      }),
    ),
  );
const gallery = (items: Record<string, unknown>[]) =>
  renderToStaticMarkup(
    createElement(VideoGalleryEditor, {
      block: { type: "video_gallery", aspect: "16:9", title: null, cover_media_id: null, items: items as never },
      onChange: () => {},
    }),
  );

describe("AC-2: red when search won't list the film — a flag, never a hold", () => {
  it("an untitled film saves, and its tile says why search skips it, in red", () => {
    const film = { youtube_id: ID, title: null, ...told };
    expect(filmHeldBackReason(film)).toBeNull(); // it saves
    expect(filmFlag(film)).toBe("No title: not in search");
    expect(gallery([film])).toMatch(/data-tone="hold"[^>]*>No title: not in search</);
  });

  it("the panel names it on the Title field, in the field's error voice", () => {
    const html = fields({ ...told });
    expect(html).toContain("No title: search engines won&#x27;t list this film.");
    expect(html).toMatch(/aria-invalid="true"[^>]*id="[^"]*-title"|id="[^"]*-title"[^>]*aria-invalid="true"/);
  });

  it("a film that states its VideoObject shows no red", () => {
    const film = { youtube_id: ID, title: "Tailor Build", ...told };
    expect(filmFlag(film)).toBeNull();
    const html = fields({ title: "Tailor Build", ...told });
    expect(html).not.toContain("search engines won");
    expect(html).not.toContain('aria-invalid="true"');
  });

  it("an untouched stored film (it saves) is red for each field search needs, not advisory", () => {
    const stored = { youtube_id: ID, title: "Old" };
    expect(filmHeldBackReason(stored)).toBeNull();
    expect(filmFlag(stored)).toBe("No description: not in search");
    expect(gallery([stored])).toMatch(/data-tone="hold"[^>]*>No description: not in search</);
    const html = fields(stored);
    expect(html).toContain("No description: search engines won&#x27;t list this film.");
    expect(html).toContain("No upload date: search engines won&#x27;t list this film.");
  });

  it("a hold still reads as a hold, first: the save is the bigger news", () => {
    expect(filmFlag({ youtube_id: ID, title: null, upload_date: "2026-10-16" })).toBe("Description needed");
    expect(filmFlag({ youtube_id: "" })).toBe("Link needed");
  });
});

describe("AC-1: Title names the film; Show the title under the film prints it", () => {
  it("the switch follows the default rule: a stored film (no key) shows, a new film's is off", () => {
    const box = (html: string) => /<input[^>]*type="checkbox"[^>]*>/.exec(html)?.[0] ?? "";
    expect(fields({ title: "T", ...told })).toContain("Show the title under the film");
    expect(box(fields({ title: "T", ...told }))).toContain("checked");
    expect(box(fields({ title: "T", show_title: false, ...told }))).not.toContain("checked");
  });

  it("the Title field says what the title does now: it names the film", () => {
    expect(fields({ ...told })).toContain("Title");
  });
});

describe("AC-5: Featured in — a published page, picked, never typed", () => {
  it("offers the site's published pages by title, and None", () => {
    const html = fields({ title: "T", ...told });
    expect(html).toContain("Featured in");
    expect(html).not.toMatch(/<input[^>]*type="url"[^>]*-featured/); // never a typed URL
  });

  it("a stored path that is no published page is red, and says the link won't show", () => {
    const html = fields({ title: "T", ...told, featured_in: "a-draft" });
    expect(html).toContain("That page isn&#x27;t published: the Watch &amp; read link won&#x27;t show.");
  });

  it("a stored path that resolves is not red", () => {
    const html = fields({ title: "T", ...told, featured_in: "about" });
    expect(html).not.toContain("isn&#x27;t published");
    expect(html).toContain("About Heather");
  });
});
