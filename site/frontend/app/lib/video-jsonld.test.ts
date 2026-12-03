// BACKLOG-0396 — VideoObject JSON-LD for the Video block and the video gallery (Madi, AEO). Each
// clause of video-jsonld.ts's header is pinned here by name; the page wiring is pinned in
// render-page.server's own suite through the blocks body.

import { describe, expect, it } from "vitest";

import { videoGalleryJsonLd, videoJsonLd, videoObject } from "./video-jsonld";

const ID = "dQw4w9WgXcQ";
const MID = "3cdd055a-1400-4574-91ba-38fcae0b1d5e";
const GMID = "3cdd055a-1400-4574-91ba-38fcae0b1d5f";
const ORIGIN = "https://example.com";
const told = { title: "Tailor Build", description: "How a site is built.", upload_date: "2026-10-16" };
const parse = (s: string | null) => JSON.parse(s ?? "null");

describe("videoObject — a complete film, or nothing", () => {
  it("carries Google's required name, thumbnailUrl and uploadDate, the description and the player", () => {
    expect(videoObject({ youtube_id: ID, ...told }, { origin: ORIGIN })).toEqual({
      "@type": "VideoObject",
      name: "Tailor Build",
      description: "How a site is built.",
      thumbnailUrl: `https://i.ytimg.com/vi/${ID}/hqdefault.jpg`,
      uploadDate: "2026-10-16T12:00:00+00:00",
      embedUrl: `https://www.youtube.com/embed/${ID}`,
    });
  });

  // Search Console, rockstarblends.com (2026-10-23): "Datetime property \"uploadDate\" is missing a timezone" and
  // "Invalid datetime value for \"uploadDate\"". The author's day goes out as a full ISO 8601 datetime with an
  // offset, at noon UTC, so its calendar date reads the same from UTC-11 to UTC+11 (the 0454 convention).
  it("uploadDate is an ISO 8601 datetime with a timezone, the author's day at noon UTC", () => {
    const node = videoObject({ youtube_id: ID, ...told, upload_date: "2026-10-21" }, { origin: ORIGIN });
    expect(node?.uploadDate).toBe("2026-10-21T12:00:00+00:00");
    expect(node?.uploadDate).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
    expect(new Date(node!.uploadDate).toISOString()).toBe("2026-10-21T12:00:00.000Z");
  });

  it("the thumbnail is the frame the page shows: the film's cover, else the gallery's, absolute", () => {
    const own = videoObject({ youtube_id: ID, cover_media_id: MID, ...told }, { galleryCover: GMID, origin: ORIGIN });
    expect(own?.thumbnailUrl).toBe(`${ORIGIN}/api/media/${MID}?w=1600`);
    const shared = videoObject({ youtube_id: ID, ...told }, { galleryCover: GMID, tall: true, origin: ORIGIN });
    expect(shared?.thumbnailUrl).toBe(`${ORIGIN}/api/media/${GMID}?w=900`); // a Short's largest rung
    expect(videoObject({ youtube_id: ID, cover_media_id: MID, ...told }, { origin: null })?.thumbnailUrl).toBe(
      `/api/media/${MID}?w=1600`,
    );
  });

  it("no node without a name, a description, a real date or a well-formed id", () => {
    for (const film of [
      { youtube_id: ID, ...told, title: "  " },
      { youtube_id: ID, ...told, description: null },
      { youtube_id: ID, ...told, upload_date: null },
      { youtube_id: ID, ...told, upload_date: "2026-02-30" },
      { youtube_id: "https://youtu.be/x", ...told },
    ]) {
      expect(videoObject(film, { origin: ORIGIN })).toBeNull();
    }
  });
});

describe("the Video block's document", () => {
  it("is one VideoObject in a schema.org context", () => {
    const doc = parse(videoJsonLd({ type: "video", youtube_id: ID, caption: null, ...told }, ORIGIN));
    expect(doc["@context"]).toBe("https://schema.org");
    expect(doc["@type"]).toBe("VideoObject");
    expect(doc.name).toBe("Tailor Build");
  });

  it("a video stored before 0396 (no description, no date) emits nothing", () => {
    expect(videoJsonLd({ type: "video", youtube_id: ID, title: "Old" }, ORIGIN)).toBeNull();
  });

  it("a description holding </script> cannot close the element", () => {
    const ld = videoJsonLd({ type: "video", youtube_id: ID, ...told, description: "</script><script>alert(1)" }, ORIGIN)!;
    expect(ld).not.toContain("</script");
    expect(ld).not.toContain("<");
    expect(parse(ld).description).toBe("</script><script>alert(1)"); // the value itself survives
  });
});

describe("the video gallery's document — an ItemList in the page's order", () => {
  const films = [
    { youtube_id: ID, ...told },
    { youtube_id: "TLR-DEMO-02", title: "Untold" }, // stored before 0396: no node, keeps its place
    { youtube_id: "TLR-DEMO-03", ...told, title: "Tailor Audience" },
  ];

  it("lists each complete film as a ListItem at its place on the rail", () => {
    const doc = parse(videoGalleryJsonLd({ type: "video_gallery", aspect: "16:9", title: "The DEMO series", items: films }, ORIGIN));
    expect(doc["@type"]).toBe("ItemList");
    expect(doc.name).toBe("The DEMO series");
    expect(doc.itemListElement.map((li: { position: number; item: { name: string } }) => [li.position, li.item.name])).toEqual([
      [1, "Tailor Build"],
      [3, "Tailor Audience"],
    ]);
    expect(doc.itemListElement[0]["@type"]).toBe("ListItem");
    expect(doc.itemListElement[0].item["@type"]).toBe("VideoObject");
  });

  it("an untitled gallery has no name; a gallery with no complete film emits nothing", () => {
    const doc = parse(videoGalleryJsonLd({ type: "video_gallery", aspect: "9:16", items: films }, ORIGIN));
    expect("name" in doc).toBe(false);
    expect(videoGalleryJsonLd({ type: "video_gallery", aspect: "16:9", items: [films[1]] }, ORIGIN)).toBeNull();
  });
});
