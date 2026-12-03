// BACKLOG-0393 — the video gallery at the editor's save boundary (PQ-21) and in the add panel
// (PQ-27). The browser half (add, reorder, remove, covers, autosave, reload) is
// e2e/video-gallery.spec.ts; this pins the rules that decide what reaches the PUT.

import { describe, expect, it } from "vitest";

import { offeredChoices, emptyLeafBlock } from "./block-choices";
import { dropIncompleteOuterBlocks, galleryHoldsTheSave, heldBackReason, savedBlockAtRisk } from "./held-back";
import {
  MAX_VIDEO_CAPTION_LEN,
  MAX_VIDEO_DESCRIPTION_LEN,
  MAX_VIDEO_TITLE_LEN,
  emptyVideoBlock,
  isUploadDate,
  todayIso,
  withEditDate,
} from "./video";
import {
  MAX_FILMS_PER_GALLERY,
  MAX_VIDEO_GALLERIES_PER_PAGE,
  countVideoGalleries,
  emptyFilm,
  emptyVideoGalleryBlock,
  filmFlag,
  filmHeldBackReason,
  rekeyByIds,
  linkDraftFor,
  type VideoGalleryBlock,
} from "./video-gallery";

const ID = "dQw4w9WgXcQ";
// 0396: a film that persists has a description and an upload date.
const TOLD = { description: "A film.", upload_date: "2026-10-16" };
const gallery = (ids: string[]): VideoGalleryBlock => ({
  ...emptyVideoGalleryBlock(),
  items: ids.map((youtube_id, i) => ({ youtube_id, title: `Film ${i + 1}`, caption: null, cover_media_id: null, ...TOLD })),
});

describe("the save boundary (PQ-21)", () => {
  it("a new gallery is born with one empty film and is held back whole", () => {
    const g = emptyVideoGalleryBlock();
    expect(g).toMatchObject({ type: "video_gallery", aspect: "16:9", items: [{ youtube_id: "" }] });
    expect(heldBackReason(g)).toBe("Not saved yet — add a YouTube link.");
    expect(dropIncompleteOuterBlocks([g])).toEqual([]);
  });

  it("a gallery with one complete film saves, and only its complete films reach the PUT", () => {
    const g = gallery(["", ID, "not-an-id", ID]);
    expect(heldBackReason(g)).toBeNull();
    const [sent] = dropIncompleteOuterBlocks([g]) as VideoGalleryBlock[];
    expect(sent.items.map((f) => f.title)).toEqual(["Film 2", "Film 4"]); // order kept
    expect(g.items).toHaveLength(4); // the editor's own state is untouched
  });

  it("other blocks pass through the prune unchanged", () => {
    const video = { type: "video", youtube_id: ID, ...TOLD };
    expect(dropIncompleteOuterBlocks([video, gallery([ID])])[0]).toBe(video);
  });

  it("a saved gallery whose last film is blanked is a saved block at risk, not a silent delete", () => {
    expect(savedBlockAtRisk([gallery([""])], [gallery([ID])])).toBe(
      "Changes not saved — add a YouTube link.",
    );
  });
});

// 0393 cold review V-1 — the edge bounds a film's title (160) and caption (300) and the gallery's
// title (160), and the PUT carries every block on the page: one over-long film 422'd every save.
// The fields stop at the bound (maxLength); this is the belt behind them, at the save boundary.
describe("the text bounds at the save boundary (V-1, PQ-21)", () => {
  const long = (n: number) => "x".repeat(n);
  const withText = (title: string | null, caption: string | null): VideoGalleryBlock => ({
    ...gallery([ID, ID]),
    items: [
      { youtube_id: ID, title: "Kept", caption: null, cover_media_id: null, ...TOLD },
      { youtube_id: ID, title, caption, cover_media_id: null, ...TOLD },
    ],
  });

  it("the bounds mirror the backend", () => {
    expect([MAX_VIDEO_TITLE_LEN, MAX_VIDEO_CAPTION_LEN]).toEqual([160, 300]);
  });

  it("a 301-character caption never reaches the payload; the film says why", () => {
    const g = withText("Long", long(301));
    expect(filmHeldBackReason(g.items[1])).toBe("Not saved yet — shorten the caption to 300 characters.");
    const [sent] = dropIncompleteOuterBlocks([g]) as VideoGalleryBlock[];
    expect(sent.items.map((f) => f.title)).toEqual(["Kept"]);
    expect(JSON.stringify(sent)).not.toContain(long(301));
  });

  it("a 161-character film title is held back the same way", () => {
    const g = withText(long(161), null);
    expect(filmHeldBackReason(g.items[1])).toBe("Not saved yet — shorten the title to 160 characters.");
    expect((dropIncompleteOuterBlocks([g])[0] as VideoGalleryBlock).items).toHaveLength(1);
  });

  it("at the bounds exactly, the film saves; counted as the edge counts (code points)", () => {
    expect(filmHeldBackReason(withText(long(160), long(300)).items[1])).toBeNull();
    expect(filmHeldBackReason({ youtube_id: ID, caption: "🎬".repeat(300), ...TOLD })).toBeNull(); // 600 UTF-16 units
  });

  it("a gallery whose only film is over-long is held back whole, and says so", () => {
    const g = gallery([ID]);
    g.items[0].caption = long(301);
    expect(heldBackReason(g)).toBe("Not saved yet — shorten a film's title or caption.");
    expect(dropIncompleteOuterBlocks([g])).toEqual([]);
  });

  it("a 161-character gallery title holds the gallery back whole", () => {
    const g = { ...gallery([ID]), title: long(161) };
    expect(heldBackReason(g)).toBe("Not saved yet — shorten the title to 160 characters."); // said by the block
    expect(dropIncompleteOuterBlocks([g])).toEqual([]);
  });

  it("the single video block has the same belt", () => {
    const video = { type: "video", youtube_id: ID, title: null, caption: long(301), ...TOLD };
    expect(heldBackReason(video)).toBe("Not saved yet — shorten the caption to 300 characters.");
    expect(dropIncompleteOuterBlocks([video])).toEqual([]);
    const titled = { ...video, caption: long(300), title: long(161) };
    expect(heldBackReason(titled)).toBe("Not saved yet — shorten the title to 160 characters.");
    const atBound = { ...video, caption: long(300) };
    expect(heldBackReason(atBound)).toBeNull();
  });
});

// 0393 cold review L-8 — a card's link draft follows an id that changes under it (an Undo that
// keeps the film count), and never fights the author's own typing.
describe("the link draft follows its film (L-8)", () => {
  it("an id changed under the card replaces a draft that no longer parses to it", () => {
    expect(linkDraftFor("https://youtu.be/TLR-SHRT-01", "TLR-SHRT-02")).toBe("TLR-SHRT-02");
    expect(linkDraftFor("https://youtu.be/TLR-SHRT-01", "")).toBe("");
  });
  it("a draft that parses to the id is the author's own: kept as typed", () => {
    expect(linkDraftFor("https://youtu.be/TLR-SHRT-01", "TLR-SHRT-01")).toBe("https://youtu.be/TLR-SHRT-01");
    expect(linkDraftFor("not a link yet", "")).toBe("not a link yet"); // an unparsed draft commits ""
  });
});

describe("the add panel (PQ-27, 0349)", () => {
  it("the video gallery sits under Video, and the root list does not grow", () => {
    const types = offeredChoices.map((c) => c.type);
    // Fourteen before 0393 (twelve plus 0340's two; Signup only with an email module). The new
    // block adds no row: it is the second choice behind "Video or Gallery".
    expect(types).not.toContain("video_gallery");
    const video = offeredChoices.find((c) => c.type === "video");
    expect(video).toMatchObject({ label: "Video or Gallery", secondary: "video" });
  });

  it("the leaf factory mints an empty gallery", () => {
    expect(emptyLeafBlock("video_gallery")).toEqual(emptyVideoGalleryBlock());
  });

  it("the caps mirror the backend", () => {
    expect(MAX_FILMS_PER_GALLERY).toBe(12);
    expect(MAX_VIDEO_GALLERIES_PER_PAGE).toBe(4);
    expect(countVideoGalleries([gallery([ID]), { type: "video" }, gallery([])])).toBe(2);
  });
});


// BACKLOG-0396 — John, 2026-10-16: "both required and filled in - use description + current date".
describe("the description and the upload date (0396)", () => {
  it("a new film and a new video are born with today's date and no description", () => {
    const today = todayIso();
    expect(emptyFilm().upload_date).toBe(today);
    expect(emptyVideoBlock().upload_date).toBe(today);
    expect(emptyFilm().description ?? null).toBeNull();
    expect(todayIso(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05"); // the author's own day
  });

  it("an upload date is a real calendar day, written YYYY-MM-DD (the edge's rule)", () => {
    for (const ok of ["2026-10-16", "2024-02-29"]) expect(isUploadDate(ok)).toBe(true);
    for (const bad of ["", null, "2026-13-01", "2026-02-30", "2025-02-29", "16/10/2026", "2026-10-16T00:00"]) {
      expect(isUploadDate(bad)).toBe(false);
    }
  });

  it("a linked film persists only with both; the panel and the tile say which is missing", () => {
    const linked = { youtube_id: ID, title: "Tailor Build", caption: null, cover_media_id: null };
    expect(filmHeldBackReason({ ...linked, upload_date: "2026-10-16" })).toBe("Not saved yet — add a description.");
    expect(filmFlag({ ...linked, upload_date: "2026-10-16" })).toBe("Description needed");
    expect(filmHeldBackReason({ ...linked, description: "A film.", upload_date: "" })).toBe(
      "Not saved yet — add an upload date.",
    ); // a cleared date asks for one
    expect(filmFlag({ ...linked, description: "A film.", upload_date: "2026-02-30" })).toBe("Date needed");
    expect(filmFlag({ ...linked, ...TOLD })).toBeNull();
    expect(filmFlag({ ...linked, youtube_id: "" })).toBe("Link needed"); // the link comes first
    expect(filmFlag({ ...linked, ...TOLD, description: "x".repeat(MAX_VIDEO_DESCRIPTION_LEN + 1) })).toBe("Too long");
  });

  it("a gallery whose linked films all lack a description is held back whole, and says so", () => {
    const g = { ...gallery([ID]), items: [{ youtube_id: ID, upload_date: "2026-10-16" }] } as VideoGalleryBlock;
    expect(heldBackReason(g)).toBe("Not saved yet — give each film a description.");
  });
});

// The stored page from before 1.1.1: its videos and films have neither field. Untouched, they save
// exactly as stored (2026-10-17, John on jh.com's six films); the first edit dates one, and from
// then on it needs a description, and only it holds the save — named in the message.
describe("a page stored before 0396: untouched saves, a changed film holds, by name", () => {
  const legacyFilm = { youtube_id: "TLR-DEMO-01", title: "Tailor | Original Build" };
  type Films = Array<Record<string, unknown>>;
  const legacyGallery = (films: Films): { type: string; items: Films } => ({ type: "video_gallery", items: films });
  const six = legacyGallery(
    ["01", "02", "03", "06", "07", "09"].map((n, i) => ({ youtube_id: `TLR-DEMO-${n}`, title: i ? `Film ${n}` : legacyFilm.title })),
  );

  it("untouched old films and an untouched old video save as stored, flagged, holding nothing", () => {
    const video = { type: "video", youtube_id: ID, title: "Old" };
    expect(heldBackReason(video)).toBeNull();
    expect(heldBackReason(six)).toBeNull();
    expect(savedBlockAtRisk([six, video], [six, video])).toBeNull();
    const [sent] = dropIncompleteOuterBlocks([six]) as unknown as Array<{ items: Films }>;
    expect(sent.items).toEqual(six.items); // every film, byte for byte: nothing dated, nothing dropped
    // BACKLOG-0447 AC-2: they save, and their flag says why search skips them.
    expect(filmFlag(six.items[0] as never)).toBe("No description: not in search");
    expect(filmFlag({ ...legacyFilm, description: "Told." } as never)).toBe("No upload date: not in search"); // an API write
  });

  it("describing ONE old film saves it; the five untouched ones never hold it (the jh.com case)", () => {
    const one = { ...six, items: [{ ...six.items[0], ...withEditDate(six.items[0], { description: "How it began." }) }, ...six.items.slice(1)] };
    expect((one.items[0] as { upload_date?: string }).upload_date).toBe(todayIso()); // the edit dated it
    expect(savedBlockAtRisk([one], [six])).toBeNull();
    const [sent] = dropIncompleteOuterBlocks([one]) as unknown as Array<{ items: Films }>;
    expect(sent.items).toHaveLength(6);
  });

  it("a changed old film without a description holds the save, by name; two by count", () => {
    const edit = (i: number, patch: Record<string, unknown>) => ({ ...six.items[i], ...withEditDate(six.items[i], patch) });
    const one = { ...six, items: [edit(0, { caption: "New caption." }), ...six.items.slice(1)] };
    const atRisk = savedBlockAtRisk([one], [six]);
    expect(atRisk).toBe("Not saved — “Tailor | Original Build” needs a description.");
    expect(galleryHoldsTheSave(one, atRisk!)).toBe(true);
    const two = { ...six, items: [one.items[0], edit(1, { caption: "x" }), ...six.items.slice(2)] };
    expect(savedBlockAtRisk([two], [six])).toBe("Not saved — 2 films need a description.");
    const untitled = legacyGallery([{ youtube_id: "TLR-DEMO-01" }, { youtube_id: "TLR-DEMO-02" }]);
    const third = { ...untitled, items: [untitled.items[0], { ...untitled.items[1], ...withEditDate(untitled.items[1], { caption: "y" }) }] };
    expect(savedBlockAtRisk([third], [untitled])).toBe("Not saved — film 2 needs a description.");
    // Removing the changed film instead is the author's call, not a risk.
    expect(savedBlockAtRisk([{ ...six, items: six.items.slice(1) } as never], [six])).toBeNull();
  });

  it("a changed old Video block holds the save in its own words; a cover change is a change too", () => {
    const stored = { type: "video", youtube_id: ID, title: "Old" };
    const covered = { ...stored, ...withEditDate(stored, { cover_media_id: "m-1" }) };
    expect(savedBlockAtRisk([covered], [stored])).toBe("Not saved — this video needs a description.");
    const told = { ...covered, description: "A film." };
    expect(savedBlockAtRisk([told], [stored])).toBeNull();
    const cleared = { ...told, upload_date: "" };
    expect(savedBlockAtRisk([cleared], [stored])).toBe("Not saved — this video needs an upload date.");
  });

  it("an edit to a dated film never re-dates it; an explicit date wins", () => {
    expect(withEditDate({ upload_date: "2020-01-02" }, { caption: "c" })).toEqual({ caption: "c" });
    expect(withEditDate({}, { upload_date: "2019-05-06" })).toEqual({ upload_date: "2019-05-06" });
  });

  // v1.1.1 cold review H-1 / M-1 (Cesar): matched by the YouTube id, never by a count.
  it("H-1: edit old A and add a complete C — A holds the save by name, though the total holds", () => {
    const a = { youtube_id: "TLR-DEMO-0A", title: "A" };
    const b = { youtube_id: "TLR-DEMO-0B", title: "B" };
    const stored = legacyGallery([a, b]);
    const c = { youtube_id: "TLR-DEMO-0C", title: "C", ...TOLD };
    const edited = { ...stored, items: [{ ...a, ...withEditDate(a, { title: "A, typo fixed" }) }, b, c] };
    expect(savedBlockAtRisk([edited], [stored])).toBe("Not saved — “A, typo fixed” needs a description.");
  });

  it("H-1 for blocks: edit old Video A and add a complete Video C — A holds the save", () => {
    const a = { type: "video", youtube_id: "TLR-DEMO-0A", title: "A" };
    const c = { type: "video", youtube_id: "TLR-DEMO-0C", title: "C", ...TOLD };
    const edited = { ...a, ...withEditDate(a, { title: "A2" }) };
    expect(savedBlockAtRisk([edited, c], [a])).toBe("Not saved — this video needs a description.");
    const both = [edited, { ...a, youtube_id: "TLR-DEMO-0D", upload_date: "2026-10-16" }];
    expect(savedBlockAtRisk(both, [a, { ...a, youtube_id: "TLR-DEMO-0D" }])).toBe("Not saved — 2 videos need a description.");
  });

  it("M-1: deleting stored A while new N is half-written holds nothing, and never blames N", () => {
    const a = { youtube_id: "TLR-DEMO-0A", title: "A" };
    const b = { youtube_id: "TLR-DEMO-0B", title: "B" };
    const n = { ...emptyFilm(), youtube_id: "TLR-DEMO-0N", title: "N" };
    const current = { ...legacyGallery([a, b]), items: [b, n] };
    expect(savedBlockAtRisk([current], [legacyGallery([a, b])])).toBeNull();
    const videoN = { type: "video", youtube_id: "TLR-DEMO-0N", upload_date: todayIso() };
    const videoA = { type: "video", youtube_id: "TLR-DEMO-0A" };
    expect(savedBlockAtRisk([videoN], [videoA])).toBeNull();
  });

  it("a stored video whose link is blanked still holds (it has no id left to match by)", () => {
    const stored = { type: "video", youtube_id: ID, title: "Old" };
    const blanked = { ...stored, youtube_id: "" };
    expect(savedBlockAtRisk([blanked], [stored])).toBe("Changes not saved — add a YouTube link.");
  });

  it("a NEW film still being written is held back as before, never holding the save", () => {
    const saved = gallery([ID]);
    const typing = { ...saved, items: [...saved.items, { ...emptyFilm(), youtube_id: "TLR-DEMO-03" }] };
    expect(savedBlockAtRisk([typing], [saved])).toBeNull();
    expect((dropIncompleteOuterBlocks([typing])[0] as VideoGalleryBlock).items).toHaveLength(1);
    expect(savedBlockAtRisk([typing], [typing])).toBeNull(); // after that save, still not "on the server"
  });
});

// v1.1.1 review L-2 / L-3.
describe("the flag's tone, and keys that follow their films", () => {
  // L-2's advisory tone for an untouched stored film is superseded by BACKLOG-0447 AC-2 (John
  // 2026-10-21): a film search will not list is red, in words; the words, not the tone, say it saves.
  it("an untouched stored film's flag names what search needs; a hold names what the save needs", () => {
    expect(filmFlag({ youtube_id: ID, title: "Old" })).toBe("No description: not in search");
    expect(filmFlag({ youtube_id: ID, upload_date: "2026-10-17" })).toBe("Description needed");
    expect(filmFlag({ youtube_id: "" })).toBe("Link needed");
  });

  it("an Undo that reorders the films keeps each film's key; a new id gets a fresh one", () => {
    let n = 100;
    const mint = () => n++;
    expect(rekeyByIds(["a", "b", "c"], [1, 2, 3], ["c", "a", "b"], mint)).toEqual([3, 1, 2]);
    expect(rekeyByIds(["a", "b"], [1, 2], ["a", "z"], mint)).toEqual([1, 100]);
    expect(rekeyByIds(["a", "a"], [1, 2], ["a", "a"], mint)).toEqual([1, 2]); // duplicates in order
  });
});
