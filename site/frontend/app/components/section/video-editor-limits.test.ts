// 0393 cold review V-1 and point #4 — the video editors stop at the edge's text bounds while the
// author types or pastes (maxLength, the TextInput/Textarea primitives' live limit), say so in the
// hint voice at the bound, and read a pasted link back as the id it saves as. The save-boundary
// belt behind maxLength is pinned in lib/section/video-gallery.test.ts.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../primitives", async (orig) => ({
  ...(await orig<typeof import("../primitives")>()),
  useImagePicker: () => async () => null,
}));

const { VideoGalleryEditor } = await import("./VideoGalleryEditor");
const { VideoFields } = await import("./VideoFields");
const { VideoBlockEditor } = await import("./VideoBlockEditor");

const ID = "dQw4w9WgXcQ";
const tag = (html: string, label: string, el: "input" | "textarea") => {
  const id = new RegExp(`<label[^>]*for="([^"]+)"[^>]*>${label}<`).exec(html)?.[1];
  return new RegExp(`<${el}[^>]*id="${id}"[^>]*>`).exec(html)?.[0] ?? "";
};

// BACKLOG-0432: a film's fields live in its Film panel (VideoFields), the gallery's title in the
// Gallery panel; the bounds and their hints are unchanged.
describe("VideoGalleryEditor — the text bounds (V-1)", () => {
  const film = (over: Record<string, unknown>) =>
    renderToStaticMarkup(
      createElement(VideoFields, {
        value: { youtube_id: ID, title: null, caption: null, ...over },
        onChange: () => {},
        titlePlaceholder: "",
        captionPlaceholder: "",
        showTitleLabel: "Show the title under the film",
      }),
    );
  const gallery = (title: string | null, items: Record<string, unknown>[] = [{ youtube_id: ID }]) =>
    renderToStaticMarkup(
      createElement(VideoGalleryEditor, {
        block: { type: "video_gallery", aspect: "16:9", title, cover_media_id: null, items: items as never },
        onChange: () => {},
      }),
    );

  it("the film's Title stops at 160, its Caption at 300, the gallery title at 160", () => {
    expect(tag(film({}), "Title", "input")).toContain('maxLength="160"');
    expect(tag(film({}), "Caption", "textarea")).toContain('maxLength="300"');
    expect(tag(gallery(null), "Title", "input")).toContain('maxLength="160"');
  });

  it("at the bound, the field says what it holds, in the hint voice", () => {
    expect(film({})).not.toContain("holds 300 characters");
    expect(film({ caption: "x".repeat(300) })).toContain("A caption holds 300 characters.");
    expect(film({ title: "x".repeat(160) })).toContain("A title holds 160 characters.");
    expect(gallery("x".repeat(160))).toContain("A gallery title holds 160 characters.");
  });

  it("the Description stops at 1000 and says so; the Upload date is a date field (0396)", () => {
    expect(tag(film({}), "Description", "textarea")).toContain('maxLength="1000"');
    expect(film({ description: "x".repeat(1000) })).toContain("A description holds 1000 characters.");
    expect(tag(film({}), "Upload date", "input")).toContain('type="date"');
  });

  it("a linked film says what 0396 still needs; an unlinked one leaves it to the link", () => {
    const changed = film({ upload_date: "" }); // dated by an edit, then the date cleared
    expect(changed).toContain("Add a description to save this film.");
    expect(changed).toContain("Add the day it went up on YouTube to save this film.");
    const told = film({ description: "A film.", upload_date: "2026-10-16" });
    expect(told).not.toContain("Add a description");
    expect(told).not.toContain("to save this film");
    expect(film({ youtube_id: "", upload_date: "" })).not.toContain("to save this film");
  });

  it("an untouched film stored before 1.1.1 is asked for a description, not as the price of saving", () => {
    const untouched = film({}); // no upload_date key at all
    // BACKLOG-0447 AC-2 words: what is missing and what it costs (search), never the save.
    expect(untouched).toContain("No description: search engines won&#x27;t list this film.");
    expect(untouched).not.toContain("to save this film");
  });

  it("an over-long film (arrived another way) says why in its panel, and its tile is flagged", () => {
    expect(film({ caption: "x".repeat(301) })).toContain("Not saved yet — shorten the caption to 300 characters.");
    expect(gallery(null, [{ youtube_id: ID, caption: "x".repeat(301) }])).toContain(">Too long<");
  });

  it("the block is its composition: the title, + Film and Settings on its row, a tile per film", () => {
    const html = gallery("The DEMO series", [{ youtube_id: ID, title: "Tailor Build" }, { youtube_id: "" }]);
    expect(html).toContain('<h2 class="tlr-video-gallery-title">The DEMO series</h2>');
    expect(html).toMatch(/>\+ Film<\/button>/);
    expect(html).toMatch(/>Settings<\/button>/);
    expect(html).toContain('aria-label="Edit film: Tailor Build"');
    expect(html).toContain('aria-label="Edit film 2"');
    expect(html).toContain(">Link needed<"); // the film without a link, flagged like "Alt needed"
    // An untouched film saves; since BACKLOG-0447 AC-2 its flag is red too, saying search skips it.
    expect(html).toMatch(/data-tone="hold"[^>]*>No description: not in search</);
    expect(html).toMatch(/data-tone="hold"[^>]*>Link needed</);
    expect(html).not.toContain("YouTube link"); // no field stacks under the preview
  });

  it("at twelve films + Film gives way to the cap line", () => {
    const html = gallery(null, Array.from({ length: 12 }, () => ({ youtube_id: ID })));
    expect(html).not.toContain("+ Film");
    expect(html).toContain("A gallery holds 12 films.");
  });
});

// BACKLOG-0435: the single video edits the way a film does — its fields are VideoFields (pinned
// above), in its one panel; the block is its published composition with "Edit video".
describe("VideoBlockEditor — cover-first, one panel", () => {
  const html = (block: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(VideoBlockEditor, {
        block: { type: "video", youtube_id: ID, title: null, caption: null, ...block },
        onChange: () => {},
      }),
    );

  it("the block is the facade with Edit video on its title row; no field stacks under it", () => {
    const out = html({ title: "Founder introduction", caption: "Two minutes." });
    expect(out).toContain('<h2 class="tlr-video-title">Founder introduction</h2>');
    expect(out).toMatch(/aria-haspopup="dialog">Edit video<\/button>/);
    expect(out).toContain('aria-label="Edit video: Founder introduction"'); // the frame opens it too
    expect(out).toContain(`https://i.ytimg.com/vi/${ID}/hqdefault.jpg`);
    expect(out).toContain('<p class="tlr-video-caption">Two minutes.</p>');
    expect(out).not.toContain("YouTube link");
    expect(out).not.toContain("<input");
  });

  it("without a link the frame says what to do, and still opens the panel", () => {
    const out = html({ youtube_id: "" });
    expect(out).toContain("Paste a YouTube link to preview the video here.");
    expect(out).toContain('aria-label="Edit video: add a YouTube link"');
    expect(html()).toContain('aria-label="Edit video: untitled"'); // never the title row's own name
  });
});

describe("the link's read-back (point #4)", async () => {
  const { SavedAsHint } = await import("./VideoFieldHints");
  const line = (draft: string, parsed: string | null) =>
    renderToStaticMarkup(createElement(SavedAsHint, { id: "h", draft, parsed }));

  it("a pasted URL reads back the id it saves as, in the hint voice", () => {
    expect(line(`https://www.youtube.com/shorts/${ID}`, ID)).toBe(`<p id="h" class="tlr-admin-hint">Saves as ${ID}</p>`);
  });

  it("nothing for a bare id, a blank field or a link that doesn't parse", () => {
    expect(line(ID, ID)).toBe("");
    expect(line("", null)).toBe("");
    expect(line("https://example.com/x", null)).toBe("");
  });
});
