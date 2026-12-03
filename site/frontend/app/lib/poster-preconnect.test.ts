// 0393 cold review L-4 — the YouTube poster preconnect is keyed on the poster host, and opens the
// connection the poster actually uses. Nothing pinned the keying; this does, through the real
// renderers, and pins the link's attributes.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PosterPreconnect } from "./poster-preconnect";
import { renderVideo } from "./video-render";
import { renderVideoGallery } from "./video-gallery-render";

const ID = "dQw4w9WgXcQ";
const link = (html: string) => renderToStaticMarkup(createElement(PosterPreconnect, { html }));
const gallery = (aspect: "16:9" | "9:16", cover: string | null = null) =>
  renderVideoGallery({ type: "video_gallery", aspect, title: null, cover_media_id: cover, items: [{ youtube_id: ID }] });

describe("the poster preconnect (L-4)", () => {
  it("a bare single video preconnects to the poster host, without crossorigin", () => {
    // An <img> without `crossorigin` takes the credentialed connection; an anonymous preconnect
    // would warm a socket the poster never uses.
    expect(link(renderVideo({ youtube_id: ID }))).toBe('<link rel="preconnect" href="https://i.ytimg.com"/>');
  });

  it("a covered single video, a bare 9:16 gallery and a covered gallery open none", () => {
    expect(link(renderVideo({ youtube_id: ID, cover_media_id: "m-1" }))).toBe("");
    expect(link(gallery("9:16"))).toBe("");
    expect(link(gallery("16:9", "m-1"))).toBe("");
  });

  it("a bare 16:9 gallery shows YouTube's poster, so it preconnects", () => {
    expect(link(gallery("16:9"))).toContain('href="https://i.ytimg.com"');
  });
});
