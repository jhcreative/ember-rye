// AC-9 of BACKLOG-0393: OLD CONTENT RENDERS BYTE-IDENTICAL.
//
// The video gallery composes three things that already ship: ADR-0112's player, the image
// gallery's slide layout and the shared slider rail. Building it must not move a byte any of them
// emits for content a site already has. These digests were recorded from the renderers BEFORE the
// gallery work touched anything (`feat/v1.0.6-lane` @ a49abd6c), so a change to any of these
// outputs fails here by name rather than surfacing as a "why does my page look different" a week
// later. A deliberate change to one of them re-records its digest in the same commit and says why.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { renderGallery, renderInlineImage } from "./gallery-render";
import { sliderShell } from "./slider";
import { renderVideo } from "./video-render";

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const ID = "dQw4w9WgXcQ";
const MID = "3cdd055a-1400-4574-91ba-38fcae0b1d5e";

const item = (n: number, extra: Record<string, unknown> = {}) => ({
  media_id: `${MID.slice(0, -1)}${n}`,
  alt: `Alt ${n}`,
  caption: n % 2 ? `Caption ${n}` : null,
  credit: n === 2 ? "Photo: J" : null,
  keywords: [],
  ...extra,
});

const gallery = (layout: string, extra: Record<string, unknown> = {}) =>
  ({
    name: "event-recap",
    title: "Summit <2025>",
    layout,
    lightbox: true,
    items: [item(1), item(2), item(3, { href: "/about" })],
    ...extra,
  }) as unknown as Parameters<typeof renderGallery>[0];

const CASES: Array<[string, () => string, string]> = [
  ["video, bare", () => renderVideo({ youtube_id: ID }), "d79cefdca105d73a"],
  [
    "video, titled + captioned",
    () => renderVideo({ youtube_id: ID, title: "Founder <intro>", caption: "A & B" }),
    "c5329cd3f11eeff2",
  ],
  ["video, with cover", () => renderVideo({ youtube_id: ID, title: "T", cover_media_id: MID }), "a6bed227a799776b"],
  // Re-recorded for BACKLOG-0509 (John, 2026-11-23: "Fix it in v1.1.6"): the default 4:3 image is
  // now the server's ar=4x3 crop at 400/900, as every other aspect is its own; the logo strip is not.
  ["gallery, slide", () => renderGallery(gallery("slide")), "125524fddb565ea7"],
  ["gallery, grid", () => renderGallery(gallery("grid")), "01fed66357738e6c"],
  // Re-recorded for BACKLOG-0473 (PQ-34): the logo strip's aria-label reads "Logo strip: activate to pause or resume
  // the scrolling", a colon where the dash was. Nothing else in the strip moved.
  ["gallery, logos", () => renderGallery(gallery("logos")), "4a956e0805e84d89"],
  ["gallery, slide, lightbox off", () => renderGallery(gallery("slide", { lightbox: false })), "76292c3772281083"],
  ["inline image, cover", () => renderInlineImage(MID, "Alt", "Title", "Cap", "cover"), "a699359f9da4e825"],
  [
    "inline image, contain",
    () => renderInlineImage(MID, "Alt", null, null, "contain", { [MID]: { width: 960, height: 1440 } }),
    "4989842efc4eada4",
  ],
  ["feed slider shell", () => sliderShell("tlr-reviews-track", "<article>x</article>", "Prev", "Next"), "7216a21e03673ac2"],
];

describe("AC-9 — old content renders byte-identical", () => {
  for (const [name, render, digest] of CASES) {
    it(name, () => {
      const html = render();
      expect(html.length, "the case renders something").toBeGreaterThan(0);
      expect(sha(html)).toBe(digest);
    });
  }
});
