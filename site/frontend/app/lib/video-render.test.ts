import { describe, it, expect } from "vitest";

import { renderVideo } from "./video-render";

const ID = "dQw4w9WgXcQ";

describe("renderVideo (BLOCKS-12)", () => {
  it("emits poster + play button and NO iframe/script at rest (AC-4)", () => {
    const html = renderVideo({ youtube_id: ID });
    // The facade contains the poster + a real play button…
    expect(html).toContain(`class="tlr-video-play"`);
    expect(html).toContain(`data-youtube-id="${ID}"`);
    expect(html).toContain(`i.ytimg.com/vi/${ID}/hqdefault.jpg`);
    expect(html).toContain("<button");
    // …and NOTHING that would contact YouTube on load.
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("youtube.com");
    expect(html).not.toContain("youtube-nocookie");
    expect(html).not.toContain("<script");
  });

  it("play button is a real labeled control (AC-9)", () => {
    const html = renderVideo({ youtube_id: ID, title: "Founder intro" });
    expect(html).toContain(`aria-label="Play video: Founder intro"`);
    expect(html).toContain(`type="button"`);
  });

  it("renders optional title (above) + caption (below), only when set (AC-7)", () => {
    const withBoth = renderVideo({ youtube_id: ID, title: "T", caption: "C" });
    expect(withBoth).toContain(`<h2 class="tlr-video-title">T</h2>`); // a real heading, as the image block's
    expect(withBoth).toContain(`<figcaption class="tlr-video-caption">C</figcaption>`);

    const bare = renderVideo({ youtube_id: ID });
    expect(bare).not.toContain("tlr-video-title");
    expect(bare).not.toContain("tlr-video-caption");
  });

  it("poster alt derives from title, empty when no title (AC-7)", () => {
    expect(renderVideo({ youtube_id: ID, title: "Demo" })).toContain(`alt="Demo"`);
    expect(renderVideo({ youtube_id: ID })).toContain(`alt=""`);
  });

  // Was "carries the visible-voice privacy note (AC-8)" — the note is gone (John, 2026-07-27):
  // it read on the page as a second, uneditable caption. Inverted rather than deleted so the
  // removal has a guard and the line cannot drift back in unnoticed.
  it("renders NO standing privacy note under the video", () => {
    const html = renderVideo({ youtube_id: ID, caption: "A caption" });
    expect(html).not.toContain("tlr-video-privacy");
    expect(html.toLowerCase()).not.toContain("no cookies or tracking");
  });

  // The guarantee the note described is structural, not copy: the facade emits no iframe and
  // no YouTube script, so the initial DOM cannot contact YouTube. That is what AC-4 buys, and
  // it survives the note's removal intact.
  it("still loads nothing third-party at rest (AC-4)", () => {
    const html = renderVideo({ youtube_id: ID });
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("youtube.com/embed");
  });

  it("escapes title/caption (no markup from author values)", () => {
    const html = renderVideo({
      youtube_id: ID,
      title: `<script>x</script>`,
      caption: `a & b`,
    });
    expect(html).not.toContain("<script>x");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("a &amp; b");
  });

  it("honest-empty: a blank id renders nothing (PQ-5)", () => {
    expect(renderVideo({ youtube_id: "" })).toBe("");
    expect(renderVideo({ youtube_id: null })).toBe("");
    expect(renderVideo({})).toBe("");
  });

  // BACKLOG-0367 — the author's cover replaces YouTube's 480px thumbnail.
  describe("cover (BACKLOG-0367)", () => {
    const MID = "3f7c1b52-0000-4000-8000-000000000001";

    it("emits the library srcset at 600/900/1600 with the honest sizes, and no ytimg URL (AC-3)", () => {
      const html = renderVideo({ youtube_id: ID, cover_media_id: MID });
      expect(html).toContain(`srcset="/api/media/${MID}?w=600 600w, /api/media/${MID}?w=900 900w, /api/media/${MID}?w=1600 1600w"`);
      expect(html).toContain(`src="/api/media/${MID}?w=900"`);
      expect(html).toMatch(/sizes="\(max-width: \d+px\) 100vw, 720px"/);
      expect(html).not.toContain("i.ytimg.com");
      // Still the facade: the play button and the id the enhancer reads, no iframe at rest.
      expect(html).toContain(`data-youtube-id="${ID}"`);
      expect(html).not.toContain("<iframe");
    });

    it("keeps the poster alt from the title, as without a cover", () => {
      expect(renderVideo({ youtube_id: ID, cover_media_id: MID, title: "Demo" })).toContain(`alt="Demo"`);
      expect(renderVideo({ youtube_id: ID, cover_media_id: MID })).toContain(`alt=""`);
    });

    it("a blank cover falls back to YouTube's poster, unchanged (AC-3)", () => {
      const html = renderVideo({ youtube_id: ID, cover_media_id: "  " });
      expect(html).toContain(`i.ytimg.com/vi/${ID}/hqdefault.jpg`);
      expect(html).not.toContain("srcset");
      expect(html).toBe(renderVideo({ youtube_id: ID }));
    });

    it("escapes a hostile cover id into the attribute", () => {
      const html = renderVideo({ youtube_id: ID, cover_media_id: `x" onerror="alert(1)` });
      expect(html).not.toContain(`" onerror="`);
    });
  });
});

