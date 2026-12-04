// BACKLOG-0568: a gallery that is the page's first media block is never deferred.
//
// `.tlr-gallery { content-visibility: auto; contain-intrinsic-size: auto 213px }` (0112) assumes every gallery is
// below the fold. One that starts in the first screen is laid out at the 213px placeholder for a frame and then at its
// real height, which pushes everything under it down (CLS 0.21 on Ember & Rye's The Band Sessions at 390). The block
// renderer marks the page's FIRST media block's gallery `data-first-screen`, and app.scss keeps that one visible; every
// later gallery keeps 0112's deferral. The real-browser proof is e2e/gallery-first-screen-0568.spec.ts.

import { afterEach, describe, expect, it, vi } from "vitest";

import type { components } from "./api/types.gen";
import { renderGallery } from "./gallery-render";
import { renderPage } from "./render-page.server";

type PageRead = components["schemas"]["PageRead"];
type Block = NonNullable<PageRead["blocks"]>[number];

const binding = (name: string) => ({
  name,
  title: null,
  layout: "grid" as const,
  lightbox: true,
  items: [
    {
      media_id: "m-1",
      alt: "a band on stage",
      caption: null,
      keywords: null,
      href: null,
      credit: null,
    },
  ],
});

const page = (blocks: Block[]): PageRead =>
  ({
    id: "00000000-0000-0000-0000-000000000001",
    slug: "the-band-sessions",
    title: "The Band Sessions",
    parent_slug: null,
    sort_order: 1,
    is_home: false,
    page_mode: "navigation",
    nav_area: "header",
    status: "published",
    created_at: "2026-12-03T00:00:00Z",
    updated_at: "2026-12-03T00:00:00Z",
    html: "",
    js: "",
    scss: "",
    content_mode: "blocks",
    blocks,
    layout: "child",
    hero_layout: "simple_text",
    feeds: [],
    galleries: [binding("first"), binding("second")],
    children: [],
    tags: [],
  }) as unknown as PageRead;

function serve(p: PageRead) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/site-settings")) {
        return new Response(
          JSON.stringify({ feeds: [], galleries: p.galleries }),
          { status: 200 },
        );
      }
      if (url.includes("/api/tags")) return new Response("[]", { status: 200 });
      return new Response(JSON.stringify(p), { status: 200 });
    }),
  );
}

const section = (text: string): Block =>
  ({
    type: "section",
    headline: null,
    content: [{ type: "p", inlines: [{ text }] }],
  }) as unknown as Block;
const gallery = (name: string): Block =>
  ({ type: "image", fit: "cover", gallery_name: name }) as unknown as Block;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const sectionTag = (html: string, name: string) =>
  html.match(
    new RegExp(`<section class="tlr-gallery" data-gallery="${name}"[^>]*>`),
  )?.[0] ?? "";

describe("BACKLOG-0568: the first media block's gallery is not deferred", () => {
  it("marks the gallery that is the page's first media block, and only that one", async () => {
    serve(
      page([
        section("Two days in the barn."),
        gallery("first"),
        section("More."),
        gallery("second"),
      ]),
    );
    const { html } = await renderPage(
      "http://api",
      "the-band-sessions",
      new Request("https://x.example/"),
    );
    expect(sectionTag(html, "first")).toContain("data-first-screen");
    expect(sectionTag(html, "second")).not.toContain("data-first-screen");
  });

  it("does not mark a gallery when another media block comes first", async () => {
    const inline = {
      type: "image",
      fit: "cover",
      media_id: "m-2",
      alt: "a guitar",
    } as unknown as Block;
    serve(page([inline, gallery("first")]));
    const { html } = await renderPage(
      "http://api",
      "the-band-sessions",
      new Request("https://x.example/"),
    );
    expect(sectionTag(html, "first")).not.toContain("data-first-screen");
  });

  it("leaves the gallery markup byte-identical without the option (0393's AC-9 digests hold)", () => {
    const g = binding("first") as unknown as Parameters<
      typeof renderGallery
    >[0];
    expect(renderGallery(g, {}, {})).toBe(renderGallery(g));
    expect(renderGallery(g, {}, { firstScreen: true })).toContain(
      'data-first-screen=""',
    );
  });
});
