// BACKLOG-0498 — a Video block's start, key moments, length and transcript: the render, the
// `?t=` contract, the player's start, the JSON-LD (duration, Clip, transcript) and the editor's
// save boundary. Each "Done when" is pinned here by number; the browser half (keyboard, JS off,
// the page's own `?t=`, zero layout shift) is e2e/video-moments.spec.ts.

import { describe, expect, it } from "vitest";

import { renderVideo } from "./video-render";
import { videoJsonLd, videoObject } from "./video-jsonld";
import { youtubeEmbedSrc } from "./video-facade-enhance";
import {
  formatClock,
  isoDuration,
  momentQuery,
  parseClock,
  publishedMoments,
  requestedStart,
  sectionTranscript,
} from "./video-timeline";
import { dropIncompleteOuterBlocks } from "./section/section-model";
import { pruneVideoTimeline, sectionAnchorOptions, timelineIssues } from "./section/video-timeline";
import { MAX_VIDEO_SECONDS, type VideoBlock } from "./section/video";

const ID = "dQw4w9WgXcQ";
const ORIGIN = "https://heather-reilly.com";
const told = { title: "Life Chain", description: "The talk.", upload_date: "2026-11-01" };
const parse = (s: string | null) => JSON.parse(s ?? "null");
const moments = [
  { label: "Intro", seconds: 0 },
  { label: "The chain begins", seconds: 77 },
  { label: "Questions", seconds: 201 },
];

describe("the clock (one function for the link, the Clip and the field)", () => {
  it("formats and parses m:ss and h:mm:ss", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(77)).toBe("1:17");
    expect(formatClock(3723)).toBe("1:02:03");
    for (const [text, s] of [["1:17", 77], ["01:17", 77], ["77", 77], ["1:02:03", 3723], [" 0:05 ", 5]] as const) {
      expect(parseClock(text)).toBe(s);
    }
    for (const bad of ["", "1:7", "1:60", "abc", "-5", "1.5", "1:02:03:04", "12:00:01"]) {
      expect(parseClock(bad), bad).toBeNull();
    }
    expect(parseClock("12:00:00")).toBe(MAX_VIDEO_SECONDS);
  });

  it("states a length in ISO 8601", () => {
    expect(isoDuration(272)).toBe("PT4M32S");
    expect(isoDuration(3600)).toBe("PT1H");
    expect(isoDuration(3723)).toBe("PT1H2M3S");
    expect(isoDuration(45)).toBe("PT45S");
    expect(isoDuration(120)).toBe("PT2M");
  });
});

describe("Done when 2: moments render as real links under the player", () => {
  it("a row of ?t= links, in time order, each with its clock and its name", () => {
    const html = renderVideo({ youtube_id: ID, ...told, moments }, undefined, { first: true });
    expect(html).toContain('<nav class="tlr-video-moments" aria-label="Key moments: Life Chain">');
    const links = [...html.matchAll(/<a class="tlr-video-moment" href="([^"]+)" data-start="(\d+)">(.*?)<\/a>/g)];
    expect(links.map((m) => [m[1], m[2]])).toEqual([
      ["?t=0", "0"],
      ["?t=77", "77"],
      ["?t=201", "201"],
    ]);
    expect(links[1][3]).toBe(
      '<span class="tlr-video-moment-time">1:17</span> <span class="tlr-video-moment-label">The chain begins</span>',
    );
    // Under the player, before the caption: the row belongs to the frame.
    expect(html.indexOf("tlr-video-moments")).toBeGreaterThan(html.indexOf("tlr-video-frame"));
  });

  it("a later Video block's links name their film, so two films never answer one link", () => {
    const html = renderVideo({ youtube_id: ID, ...told, moments }, undefined, { first: false });
    expect(html).toContain(`href="?v=${ID}&amp;t=77"`);
    expect(momentQuery(77, ID, true)).toBe("?t=77");
    expect(momentQuery(77, ID, false)).toBe(`?v=${ID}&t=77`);
  });

  it("escapes a label, and states only complete, ordered moments", () => {
    const html = renderVideo(
      { youtube_id: ID, moments: [{ label: '<img src=x onerror="1">', seconds: 5 }] },
      undefined,
      { first: true },
    );
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
    expect(
      publishedMoments([
        { label: "A", seconds: 10 },
        { label: " ", seconds: 20 },
        { label: "B", seconds: null },
        { label: "C", seconds: 10 },
        { label: "D", seconds: 5 },
        { label: "E", seconds: 30 },
      ]),
    ).toEqual([
      { label: "A", seconds: 10 },
      { label: "E", seconds: 30 },
    ]);
  });

  it("a video without moments renders exactly what it rendered before (old content)", () => {
    const before = renderVideo({ youtube_id: ID, ...told });
    expect(renderVideo({ youtube_id: ID, ...told, moments: [] }, undefined, { first: true })).toBe(
      before.replace('<figure class="tlr-video">', '<figure class="tlr-video" data-tlr-video-block>'),
    );
    expect(before).not.toContain("data-tlr-video-block"); // a feed card's film is not a block
    expect(before).not.toContain("tlr-video-moments");
    expect(before).not.toContain("data-start");
  });

  it("the block's own start rides the play button", () => {
    expect(renderVideo({ youtube_id: ID, start: 12 })).toContain('data-start="12"');
    expect(renderVideo({ youtube_id: ID, start: 0 })).not.toContain("data-start");
  });
});

describe("Done when 2 and 3: where the player starts", () => {
  it("the nocookie embed carries start= only when there is one", () => {
    expect(youtubeEmbedSrc(ID, ORIGIN, null)).toBe(
      `https://www.youtube-nocookie.com/embed/${ID}?autoplay=1&origin=${encodeURIComponent(ORIGIN)}`,
    );
    expect(youtubeEmbedSrc(ID, ORIGIN, 77)).toBe(
      `https://www.youtube-nocookie.com/embed/${ID}?autoplay=1&start=77&origin=${encodeURIComponent(ORIGIN)}`,
    );
    expect(youtubeEmbedSrc(ID, ORIGIN, 0)).not.toContain("start=");
    expect(youtubeEmbedSrc("bad id", ORIGIN, 5)).toBeNull();
  });

  it("the page's ?t= names the first block's film, or the one v= names", () => {
    expect(requestedStart("?t=77", ID, true)).toBe(77);
    expect(requestedStart("?t=77s", ID, true)).toBe(77);
    expect(requestedStart("?t=77", ID, false)).toBeNull();
    expect(requestedStart(`?v=${ID}&t=77`, ID, false)).toBe(77);
    expect(requestedStart("?v=aaaaaaaaaaa&t=77", ID, true)).toBeNull();
    for (const bad of ["", "?t=", "?t=-4", "?t=1:17", "?t=7e2", `?t=${MAX_VIDEO_SECONDS + 1}`, "?t=77x"]) {
      expect(requestedStart(bad, ID, true), bad).toBeNull();
    }
  });
});

describe("Done when 4: VideoObject gains duration, hasPart Clips and transcript", () => {
  const page = { path: "/blog/life-chain", first: true, transcript: null };

  it("duration is ISO 8601; each moment is a Clip with its ?t= url, its start and its end", () => {
    const node = videoObject({ youtube_id: ID, ...told, duration: 272, moments }, { origin: ORIGIN, page });
    expect(node?.duration).toBe("PT4M32S");
    expect(node?.hasPart).toEqual([
      { "@type": "Clip", name: "Intro", startOffset: 0, endOffset: 77, url: `${ORIGIN}/blog/life-chain?t=0` },
      { "@type": "Clip", name: "The chain begins", startOffset: 77, endOffset: 201, url: `${ORIGIN}/blog/life-chain?t=77` },
      { "@type": "Clip", name: "Questions", startOffset: 201, endOffset: 272, url: `${ORIGIN}/blog/life-chain?t=201` },
    ]);
  });

  it("without a length the last Clip has no end, and the node no duration", () => {
    const node = videoObject({ youtube_id: ID, ...told, moments }, { origin: ORIGIN, page });
    expect(node).not.toHaveProperty("duration");
    expect(node?.hasPart?.[2]).toEqual({
      "@type": "Clip",
      name: "Questions",
      startOffset: 201,
      url: `${ORIGIN}/blog/life-chain?t=201`,
    });
  });

  it("a later block's Clip urls carry v=, matching its links", () => {
    const node = videoObject({ youtube_id: ID, ...told, moments }, { origin: ORIGIN, page: { ...page, first: false } });
    expect(node?.hasPart?.[1].url).toBe(`${ORIGIN}/blog/life-chain?v=${ID}&t=77`);
  });

  it("transcript is the named Section's text, when the page resolves it", () => {
    const node = videoObject(
      { youtube_id: ID, ...told, transcript_anchor: "transcript" },
      { origin: ORIGIN, page: { ...page, transcript: "Welcome.\nThis is the chain." } },
    );
    expect(node?.transcript).toBe("Welcome.\nThis is the chain.");
  });

  it("a film without any of them is the node it was (old content)", () => {
    const node = videoObject({ youtube_id: ID, ...told }, { origin: ORIGIN, page });
    expect(Object.keys(node ?? {}).sort()).toEqual(
      ["@type", "description", "embedUrl", "name", "thumbnailUrl", "uploadDate"].sort(),
    );
  });

  it("validates as schema.org's shape: VideoObject → hasPart Clip, every Clip in range", () => {
    const doc = parse(
      videoJsonLd({ type: "video", youtube_id: ID, ...told, duration: 272, moments }, ORIGIN, undefined, {
        ...page,
        transcript: "Words.",
      }),
    );
    expect(doc["@context"]).toBe("https://schema.org");
    expect(doc["@type"]).toBe("VideoObject");
    // Google's VideoObject required set, and its Clip required set (name, startOffset, url).
    for (const k of ["name", "thumbnailUrl", "uploadDate"]) expect(typeof doc[k]).toBe("string");
    expect(doc.duration).toMatch(/^PT(\d+H)?(\d+M)?(\d+S)?$/);
    expect(typeof doc.transcript).toBe("string");
    let previousEnd = 0;
    for (const clip of doc.hasPart) {
      expect(clip["@type"]).toBe("Clip");
      expect(typeof clip.name).toBe("string");
      expect(Number.isInteger(clip.startOffset)).toBe(true);
      expect(clip.startOffset).toBeGreaterThanOrEqual(previousEnd);
      expect(clip.endOffset).toBeGreaterThan(clip.startOffset);
      expect(clip.endOffset).toBeLessThanOrEqual(272);
      const url = new URL(clip.url);
      expect(url.origin + url.pathname).toBe(`${ORIGIN}/blog/life-chain`);
      expect(url.searchParams.get("t")).toBe(String(clip.startOffset));
      previousEnd = clip.endOffset;
    }
  });

  it("the Section's text: subheadings, paragraphs and list items, citation markers dropped", () => {
    expect(
      sectionTranscript({
        type: "section",
        headline: { type: "h2", inlines: [{ text: "Transcript" }] },
        content: [
          { type: "p", inlines: [{ text: "Welcome " }, { text: "all", marks: ["strong"] }, { type: "cite", cite_id: "a" }, { text: "." }] },
          { type: "h3", inlines: [{ text: "Part two" }] },
          { type: "ul", items: [{ type: "li", inlines: [{ text: "One" }] }, { type: "li", inlines: [{ text: "Two" }] }] },
          { type: "p", inlines: [{ text: "  " }] },
        ],
      }),
    ).toBe("Welcome all.\nPart two\nOne\nTwo");
  });
});

describe("Done when 1, the editor's half: the save sends only what the edge takes (PQ-21)", () => {
  const base: VideoBlock = { type: "video", youtube_id: ID, ...told };

  it("a block without a timeline is untouched", () => {
    expect(pruneVideoTimeline(base)).toBe(base);
  });

  it("half-made, duplicate and out-of-range moments stay in the editor, flagged, and out of the PUT", () => {
    const block = {
      ...base,
      start: 300,
      duration: 240,
      moments: [
        { label: "B", seconds: 90 },
        { label: "", seconds: 30 },
        { label: "No time yet", seconds: null },
        { label: "A", seconds: 10 },
        { label: "Twin", seconds: 90 },
        { label: "Too late", seconds: 240 },
      ],
      transcript_anchor: "gone",
    } as unknown as VideoBlock;
    expect(pruneVideoTimeline(block)).toEqual({
      ...base,
      duration: 240,
      moments: [
        { label: "A", seconds: 10 },
        { label: "B", seconds: 90 },
      ],
      transcript_anchor: "gone",
    });
    const issues = timelineIssues(block, []);
    expect(issues.start).toBe("After the film's end: not saved.");
    expect(issues.moments.map((m) => m.time ?? m.label)).toEqual([
      null,
      "Name this moment to save it.",
      "Add when it starts to save this moment.",
      null,
      "Moment 1 starts at 1:30 too: only that one is saved.",
      "After the film's end: not saved.",
    ]);
    expect(issues.transcript).toBe("No Section on this page has that anchor: search won't read a transcript.");
    // No UI string carries an em or en dash (PQ-34).
    expect(JSON.stringify(issues)).not.toMatch(/[–—]/);
  });

  it("emptied fields are absent, never null, in the payload (T-1)", () => {
    const block = { ...base, start: null, duration: null, moments: [], transcript_anchor: "" } as unknown as VideoBlock;
    expect(dropIncompleteOuterBlocks([block])).toEqual([base]);
  });

  it("the Transcript is chosen among this page's anchored Sections, first one per anchor", () => {
    const section = (anchor: string | undefined, text: string) => ({
      type: "section",
      ...(anchor ? { anchor } : {}),
      headline: { type: "h2", inlines: [{ text }] },
      content: [],
    });
    expect(
      sectionAnchorOptions([section("transcript", "Transcript"), section(undefined, "Intro"), section("transcript", "Again"), section("notes", "")]),
    ).toEqual([
      { anchor: "transcript", label: "Transcript (#transcript)" },
      { anchor: "notes", label: "#notes" },
    ]);
  });
});
