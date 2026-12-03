// BLOCKS-02 render-pipeline tests (Pete + Nathan).
//
// AC-1 (this file, `describe("AC-1 code-mode parity")`) is the migration safety
// net: it captures the EXACT output of today's Code-mode pipeline as inline
// snapshots, committed BEFORE the `content_mode` branch lands (Jen's advisory R1).
// If the branch ever changes a Code-mode byte, a snapshot fails. The other
// describes (AC-2/AC-6/AC-7/AC-8/AC-9/AC-10/DOD-5) exercise the new Blocks path.
//
// We drive the real `fetchPage` through a mocked global.fetch so the assembled
// `RenderedPage` is the genuine pipeline output — no re-implementation of the
// transform under test (DOD-1 honesty: the test exercises the shipped code path).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAGE_HEAD_SLOT } from "./page-head-slot";

import { renderPage, renderChildPage } from "./render-page.server";
import { buildIife, isolateBlockJs } from "./scope-client";
import { moduleRegistry } from "../modules/index";
import type { ModuleEntry } from "../modules/types";
import type { components } from "./api/types.gen";

type PageRead = components["schemas"]["PageRead"];

// ── Test harness: mock the same-origin backend fetch ──────────────────────────
//
// fetchPage makes up to two kinds of GET: the page itself (`/api/pages/...`) and,
// for feed pages, `/api/feeds/data?...`. We route on the URL so one test can stub
// both. Every test installs its own page; no shared mutable state (PQ-7).

interface FeedDataResponse {
  name: string;
  status: "ok" | "empty" | "stale" | "error";
  items: unknown[];
  fetched_at: string | null;
}

function installFetch(
  page: PageRead,
  feeds: Record<string, FeedDataResponse> = {},
  tags: unknown[] = [],
  siteSettings: { site_title?: string | null } | null = null,
) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/feeds/data")) {
      const u = new URL(url, "http://test.local");
      const name = u.searchParams.get("name") ?? "";
      const data = feeds[name];
      if (!data) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(data), { status: 200 });
    }
    // The tag list (Tags block published-count map, BLOCKS-09).
    if (url.includes("/api/tags")) {
      return new Response(JSON.stringify(tags), { status: 200 });
    }
    // Site settings (ADR-0041 seam — the editable Site Title for publisher/author —
    // and, since BIND-01, the site-level feed/gallery registry). A null override
    // with no page-fixture bindings serves 404 so the identity seam still falls back
    // to PUBLIC_SITE_NAME; every other test's `feeds`/`galleries` stay declared on
    // its page fixture (the pre-BIND-01 shape) and are transparently mirrored here —
    // no per-test rewrite needed for the site-registry move.
    if (url.includes("/api/site-settings")) {
      const pageFeeds = page.feeds ?? [];
      const pageGalleries = page.galleries ?? [];
      if (
        siteSettings === null &&
        pageFeeds.length === 0 &&
        pageGalleries.length === 0
      ) {
        return new Response("not found", { status: 404 });
      }
      return new Response(
        JSON.stringify({
          ...siteSettings,
          feeds: pageFeeds,
          galleries: pageGalleries,
        }),
        { status: 200 },
      );
    }
    // The page read.
    return new Response(JSON.stringify(page), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const req = () => new Request("https://clienttest.example/");

// A minimal Code-mode page with sane defaults; override per test.
const codePage = (over: Partial<PageRead> = {}): PageRead => ({
  id: "00000000-0000-0000-0000-000000000001",
  slug: "about",
  title: "About",
  parent_slug: null,
  sort_order: 1,
  is_home: false,
  page_mode: "navigation",
  nav_area: "header",
  status: "published",
  created_at: "2026-06-22T00:00:00Z",
  updated_at: "2026-06-22T00:00:00Z",
  html: "<p>About ClientTest</p>",
  js: "",
  scss: "",
  content_mode: "code",
  blocks: [],
  layout: "child",
  hero_layout: "simple_text",
  feeds: [],
  galleries: [],
  children: [],
  tags: [],
  ...over,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ── AC-1 · Code-mode byte-for-byte parity (snapshots committed pre-branch) ────
//
// These snapshots are the baseline. They were generated against the unmodified
// render-page.server.ts (today's pipeline). The `content_mode` branch must keep
// every one identical — that is the whole "zero behavior change" guarantee.

// BACKLOG-0500: a pillar's or a mount's ItemList is the mainEntity of its CollectionPage.
const collectionList = <T,>(d: T): T =>
  (d as { "@type"?: string })["@type"] === "CollectionPage"
    ? (d as unknown as { mainEntity: T }).mainEntity
    : d;

describe("AC-1 code-mode parity", () => {
  it("plain leaf page — html verbatim, no css/iife/jsonLd", async () => {
    installFetch(codePage());
    const r = await renderPage("http://api", "about", req());
    expect(r).toMatchSnapshot();
  });

  it("page with SCSS + JS — scoped css + IIFE-wrapped js", async () => {
    installFetch(
      codePage({
        slug: "styled",
        title: "Styled",
        scss: ".box { color: red; .inner { color: blue; } }",
        js: "root.dataset.ready = '1';",
      }),
    );
    const r = await renderPage("http://api", "styled", req());
    expect(r).toMatchSnapshot();
  });

  it("pillar page — system child list composed into the body", async () => {
    installFetch(
      codePage({
        slug: "services",
        title: "Services",
        html: "<h1>Services</h1><nav data-pillar-children></nav>",
        children: [
          {
            id: "c1",
            slug: "web",
            title: "Web Design",
            nav_area: "header",
            parent_slug: "services",
            sort_order: 1,
            is_home: false,
            page_mode: "navigation",
            status: "published",
            created_at: "2026-06-22T00:00:00Z",
            updated_at: "2026-06-22T00:00:00Z",
          },
        ],
      }),
    );
    const r = await renderPage("http://api", "services", req());
    expect(r).toMatchSnapshot();
  });

  it("gallery page — system gallery markup + ImageGallery JSON-LD", async () => {
    installFetch(
      codePage({
        slug: "gallery",
        title: "Gallery",
        html: "<p>frames</p>{{gallery.event-recap}}",
        galleries: [
          {
            name: "event-recap",
            title: "Summit 2025",
            layout: "slide",
            lightbox: true,
            items: [
              {
                media_id: "m-1",
                alt: "a panel talk",
                caption: "On the panel",
                keywords: null,
                href: null,
                credit: null,
              },
            ],
          },
        ],
      }),
    );
    const r = await renderPage("http://api", "gallery", req());
    expect(r).toMatchSnapshot();
  });

  it("feed page — author loop expanded + NewsArticle JSON-LD", async () => {
    installFetch(
      codePage({
        slug: "news",
        title: "News",
        html: "<ul>{{#feed.news}}<li>{{title}}</li>{{/feed.news}}</ul>",
        feeds: [
          {
            name: "news",
            kind: "rss",
            url: "https://example.com/rss",
            count: 9,
          },
        ],
      }),
      {
        news: {
          name: "news",
          status: "ok",
          items: [
            {
              title: "Hello",
              link: "https://example.com/a",
              guid: "g1",
              description_html: "<p>hi</p>",
              description_text: "hi",
              pub_date: "2026-06-01T00:00:00Z",
              image: null,
            },
          ],
          fetched_at: "2026-06-22T00:00:00Z",
        },
      },
    );
    const r = await renderPage("http://api", "news", req());
    expect(r).toMatchSnapshot();
  });
});

// ── Blocks-mode fixtures ──────────────────────────────────────────────────────

type SectionBlock = components["schemas"]["SectionBlock"];
type CodeBlock = components["schemas"]["CodeBlock"];

const section = (text: string): SectionBlock => ({
  type: "section",
  keep_narrow: false,
  headline: { type: "h2", inlines: [{ text }] },
  content: [{ type: "p", inlines: [{ type: "text", text: `${text} body` }] }],
});

const code = (over: Partial<CodeBlock> = {}): CodeBlock => ({
  type: "code",
  html: "",
  js: "",
  scss: "",
  ...over,
});

const blocksPage = (
  blocks: NonNullable<PageReadT["blocks"]>,
  over: Partial<PageReadT> = {},
): PageReadT =>
  codePage({
    slug: "blk",
    title: "Blocks",
    content_mode: "blocks",
    blocks,
    html: "",
    ...over,
  });

type PageReadT = components["schemas"]["PageRead"];

const galleryBinding = (name = "event-recap") => ({
  name,
  title: "Summit 2025",
  layout: "slide" as const,
  lightbox: true,
  items: [
    {
      media_id: "m-1",
      alt: "a panel talk",
      caption: "On the panel",
      keywords: null,
      href: null,
      credit: null,
    },
  ],
});

// ── AC-2 · Ordered dispatch ───────────────────────────────────────────────────

describe("AC-2 ordered dispatch", () => {
  it("emits each block fragment in stack order, concatenated", async () => {
    installFetch(
      blocksPage([
        section("First"),
        code({ html: "<div class='mid'>middle</div>" }),
        { type: "image", fit: "cover", media_id: "m-7", alt: "an inline image" },
      ]),
    );
    const r = await renderPage("http://api", "blk", req());
    const iFirst = r.html.indexOf("First");
    const iMid = r.html.indexOf("middle");
    const iImg = r.html.indexOf("an inline image");
    expect(iFirst).toBeGreaterThanOrEqual(0);
    expect(iMid).toBeGreaterThan(iFirst);
    expect(iImg).toBeGreaterThan(iMid);
  });

  it("reordering the blocks reorders the output deterministically", async () => {
    installFetch(blocksPage([section("Alpha"), section("Beta")]));
    const a = await renderPage("http://api", "blk", req());
    expect(a.html.indexOf("Alpha")).toBeLessThan(a.html.indexOf("Beta"));

    installFetch(blocksPage([section("Beta"), section("Alpha")]));
    const b = await renderPage("http://api", "blk", req());
    expect(b.html.indexOf("Beta")).toBeLessThan(b.html.indexOf("Alpha"));
  });

  it("runs the existing pillar tail on the assembled blocks body", async () => {
    installFetch(
      blocksPage([section("Hub")], {
        children: [
          {
            id: "c1",
            slug: "leaf",
            title: "Leaf",
            parent_slug: "blk",
            sort_order: 1,
            is_home: false,
            page_mode: "navigation",
            nav_area: "header",
            status: "published",
            created_at: "2026-06-22T00:00:00Z",
            updated_at: "2026-06-22T00:00:00Z",
          },
        ],
      }),
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.isPillar).toBe(true);
    // The system child list (pillar tail) is appended to the assembled Section body.
    expect(r.html).toContain('href="/blk/leaf"');
    expect(r.html.indexOf("Hub")).toBeLessThan(r.html.indexOf("/blk/leaf"));
  });
});

// ── MOD-11 · the Providers-typed open-record card (openRecordFeedCard) ────────────────

describe("MOD-11 provider gallery-feed card", () => {
  const providerItem = (over: Record<string, unknown> = {}) => ({
    title: "Angela Fisher, PhD",
    link: "https://booking.example.com/angela",
    cta_label: "Book with Angela",
    slug: "angela-fisher",
    description: "A board-certified therapist with twelve years of experience.",
    regions_values: ["MA", "NY"],
    services_values: ["Initial Consultation"],
    ...over,
  });

  const moduleBinding = (moduleKey: string, name = "consult") => ({
    name,
    kind: "module" as const,
    module_key: moduleKey,
    feed_ref: "all",
    count: 20,
  });

  it("AC-01/02/03/04/05/06 — a Providers item gets the media/body carousel card, no facets, no CTA, and the panel trigger (not the popover)", async () => {
    installFetch(
      blocksPage(
        [{ type: "media", feed_name: "consult", placement: "inline" }],
        {
          feeds: [moduleBinding("providers")],
        },
      ),
      {
        consult: {
          name: "consult",
          status: "ok",
          items: [providerItem()],
          fetched_at: "2026-08-18T00:00:00Z",
        },
      },
    );
    const r = await renderPage("http://api", "blk", req());

    // AC-01 — the 4:5 image modifier class, not the shared 4:3 box alone.
    expect(r.html).toMatch(/class="tlr-feed-img tlr-feed-img--provider(\s|")/);

    // AC-02 — the stacked media/body wrapper (portrait+info above, name below), not the
    // default card's plain stack. `.tlr-feed-provider-media` is the carousel refinement's
    // own wrapper (Nathan, 2026-08-19) — the image and info button's shared positioning
    // context; the name lives alone in `.tlr-feed-provider-body`.
    expect(r.html).toContain('class="tlr-feed-provider"');
    expect(r.html).toContain('class="tlr-feed-provider-media"');
    expect(r.html).toContain('class="tlr-feed-provider-body"');
    expect(r.html).toContain('class="tlr-feed-name tlr-feed-name--provider"');
    expect(r.html).toContain("Angela Fisher, PhD");

    // AC-03 — no facet/tag row, even though the record carries regions_values/services_values.
    expect(r.html).not.toContain("tlr-feed-facet");

    // Carousel refinement (Nathan, 2026-08-19, John live against bih-28's real data): the
    // booking CTA is dropped from this card entirely — it stays in the sidepanel and on the
    // Providers directory grid, just not here. `cta_label`'s wording is still the backend's
    // own concern (test_provider_feeds.py); this test only asserts the carousel never
    // renders it, regardless of what feeds.py generated.
    expect(r.html).not.toContain("tlr-feed-cta");
    expect(r.html).not.toContain("Book with Angela");

    // AC-05 — the provider-styled info affordance, not the core card's plain one.
    expect(r.html).toContain('class="tlr-feed-info tlr-feed-info--provider"');

    // AC-06 — a plain trigger with the panel contract's data attributes, NOT the native
    // popover pair (no popovertarget, no [popover] intro block for this item).
    expect(r.html).toContain("data-tlr-provider-panel");
    expect(r.html).toContain('data-provider-slug="angela-fisher"');
    expect(r.html).toContain('data-provider-name="Angela Fisher, PhD"');
    expect(r.html).not.toContain("popovertarget");
    expect(r.html).not.toContain("tlr-feed-intro");
  });

  it("omits the info button entirely for a provider record with no slug (PQ-5 — no dead trigger)", async () => {
    installFetch(
      blocksPage(
        [{ type: "media", feed_name: "consult", placement: "inline" }],
        {
          feeds: [moduleBinding("providers")],
        },
      ),
      {
        consult: {
          name: "consult",
          status: "ok",
          items: [providerItem({ slug: "" })],
          fetched_at: "2026-08-18T00:00:00Z",
        },
      },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).not.toContain("data-tlr-provider-panel");
    expect(r.html).not.toContain("tlr-feed-info");
  });

  it("DoD — a non-Providers module feed (blog) is unaffected: 4:3 image, facets visible, the original popover", async () => {
    installFetch(
      blocksPage([{ type: "media", feed_name: "posts", placement: "inline" }], {
        feeds: [moduleBinding("blog", "posts")],
      }),
      {
        posts: {
          name: "posts",
          status: "ok",
          items: [
            {
              title: "Five Things About Intake",
              link: "/blog/five-things",
              description: "A short post about what to expect.",
              tags_values: ["Guides"],
            },
          ],
          fetched_at: "2026-08-18T00:00:00Z",
        },
      },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toMatch(/class="tlr-feed-img(\s|")/); // no --provider modifier
    expect(r.html).not.toContain("tlr-feed-img--provider");
    expect(r.html).not.toContain("tlr-feed-provider");
    expect(r.html).toContain("tlr-feed-facet"); // facets still render
    expect(r.html).toContain("popovertarget"); // the original zero-JS popover, untouched
    expect(r.html).toContain("tlr-feed-intro");
    expect(r.html).not.toContain("data-tlr-provider-panel");
  });
});

// ── AC-6 · Image block reuses the gallery path ────────────────────────────────

describe("AC-6 image reuse", () => {
  it("gallery_name renders identical markup + JSON-LD to the page-binding render", async () => {
    const binding = galleryBinding();
    // Blocks-mode image block referencing the binding.
    installFetch(
      blocksPage([{ type: "image", fit: "cover", gallery_name: "event-recap" }], {
        galleries: [binding],
      }),
    );
    const blk = await renderPage("http://api", "blk", req());

    // Same binding rendered via the Code-mode gallery path. BIND-01 (2026-08-17)
    // retired auto-append for the site registry (see render-page.server.ts's
    // `assembleCodeBody` comment) — an explicit `{{gallery.NAME}}` token is now the
    // only way a Code-mode page places one, same as it always has been for Blocks.
    installFetch(
      codePage({
        slug: "blk",
        title: "Blocks",
        html: "{{gallery.event-recap}}",
        galleries: [binding],
      }),
    );
    const code = await renderPage("http://api", "blk", req());

    // Identical gallery <section> markup and identical ImageGallery JSON-LD.
    expect(blk.html).toContain(
      '<section class="tlr-gallery" data-gallery="event-recap"',
    );
    expect(blk.html).toContain('<figure class="tlr-gallery-figure">');
    expect(blk.jsonLd).toEqual(code.jsonLd);
    expect(blk.jsonLd[0]).toContain('"@type":"ImageGallery"');
  });

  it("media_id renders a single accessible <figure> with its required alt", async () => {
    installFetch(
      blocksPage([{ type: "image", fit: "cover", media_id: "m-3", alt: "a lone image" }]),
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('<figure class="tlr-image-figure">');
    expect(r.html).toContain('alt="a lone image"');
    expect(r.html).toContain("/api/media/m-3");
  });

  // BACKLOG-0201 AC-2 — the intrinsic pair a "whole image" block reserves its box with comes
  // from the PAGE read's own `media_dimensions` sidecar (the site-settings map covers only
  // gallery media, so without this hop the pair would never be known for a body image).
  it("a fit='contain' block takes its intrinsic box from the page read's media_dimensions", async () => {
    installFetch(
      blocksPage(
        [
          { type: "image", fit: "contain", media_id: "m-4", alt: "a tall portrait" },
          { type: "image", fit: "cover", media_id: "m-3", alt: "a lone image" },
        ],
        { media_dimensions: { "m-4": { width: 600, height: 1034 } } },
      ),
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('width="600" height="1034"');
    expect(r.html).toContain('src="/api/media/m-4?w=400"');
    expect(r.html).toContain("--tlr-image-w: 600; --tlr-image-h: 1034");
    // The cover block on the same page is untouched: still the 3:2 crop and its 900x600 box.
    expect(r.html).toContain('src="/api/media/m-3?w=400&amp;ar=3x2"');
    expect(r.html).toContain('width="900" height="600"');
  });
});

// ── AC-7 · Media block reuses the feed path ───────────────────────────────────

describe("AC-7 media reuse", () => {
  const feedData = {
    name: "news",
    status: "ok" as const,
    items: [
      {
        title: "Story",
        link: "https://example.com/s",
        guid: "g1",
        description_html: "<p>body</p>",
        description_text: "body",
        pub_date: "2026-06-01T00:00:00Z",
        image: null,
      },
    ],
    fetched_at: "2026-06-22T00:00:00Z",
  };

  it("feed_name renders the feed items + identical NewsArticle JSON-LD", async () => {
    installFetch(
      blocksPage([{ type: "media", feed_name: "news", placement: "inline" }], {
        feeds: [
          {
            name: "news",
            kind: "rss",
            url: "https://example.com/rss",
            count: 9,
          },
        ],
      }),
      { news: feedData },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('href="https://example.com/s"');
    expect(r.html).toContain("Story");
    expect(r.jsonLd[0]).toContain('"@type":"ItemList"');
    expect(r.jsonLd[0]).toContain('"@type":"NewsArticle"');
  });

  // The drop cap opens the page ONCE (John, 2026-07-27). "First" is a page-level fact, so the
  // page decides it — and it is the first SECTION, not block zero: a page may open with a
  // hero, an image or a gallery and the lead panel is still the first section after it.
  it("marks only the FIRST section --lead, even when another block opens the page", async () => {
    const para = (t: string) => ({
      type: "section" as const,
      keep_narrow: false,
      content: [
        { type: "p" as const, inlines: [{ type: "text" as const, text: t }] },
      ],
    });
    installFetch(
      blocksPage([
        { type: "video", youtube_id: "dQw4w9WgXcQ" },
        para("First."),
        para("Second."),
      ]),
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html.match(/tlr-section--lead/g) ?? []).toHaveLength(1);
    // …and it is the one holding the FIRST paragraph, not merely some section.
    expect(r.html).toMatch(/tlr-section--lead[^]*?First\./);
    expect(r.html.indexOf("tlr-section--lead")).toBeLessThan(
      r.html.indexOf("Second."),
    );
  });

  it("a page with no section renders no --lead marker at all", async () => {
    installFetch(blocksPage([{ type: "video", youtube_id: "dQw4w9WgXcQ" }]));
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).not.toContain("tlr-section--lead");
  });

  it("a video block renders the facade poster + play button, no iframe at rest (BLOCKS-12)", async () => {
    installFetch(blocksPage([{ type: "video", youtube_id: "dQw4w9WgXcQ" }]));
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('class="tlr-video-play"');
    expect(r.html).toContain('data-youtube-id="dQw4w9WgXcQ"');
    expect(r.html).not.toContain("<iframe");
  });

  // Regression: a static/custom (or module) feed carries ARBITRARY record keys, so its
  // item_html must interpolate against the record's OWN keys (renderRecord) — NOT the fixed
  // RSS FIELD_KEYS (renderItem), which would leave {{date}}/{{artist}}/… as literal tokens on
  // the public page. Surfaced by the Ember & Rye showcase seed's "upcoming sets" custom feed.
  it("a custom feed's item_html interpolates the record's own keys, not literal tokens", async () => {
    installFetch(
      blocksPage(
        [{ type: "media", feed_name: "upcoming", placement: "inline" }],
        {
          feeds: [
            {
              name: "upcoming",
              kind: "static",
              feed_type: "custom",
              item_html: "<li>{{date}} — {{artist}} ({{note}})</li>",
              count: 6,
              records: [],
            },
          ],
        },
      ),
      {
        upcoming: {
          name: "upcoming",
          status: "ok" as const,
          items: [
            {
              date: "Wed 7:30",
              artist: "The Nightform Trio",
              note: "post-bop",
            },
          ],
          fetched_at: null,
        },
      },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain("The Nightform Trio");
    expect(r.html).toContain("Wed 7:30");
    expect(r.html).toContain("post-bop");
    expect(r.html).not.toContain("{{date}}");
    expect(r.html).not.toContain("{{artist}}");
  });

  // A feed item whose link is a YouTube video plays INLINE via the same facade the VideoBlock
  // uses (renderVideo → .tlr-video-play[data-youtube-id]; the existing video-facade-enhance
  // swaps in a youtube-nocookie iframe on click) — it does NOT render an outbound link. So a
  // YouTube RSS feed plays in place instead of navigating away.
  it("a YouTube-link feed item renders an inline play facade, not an outbound link", async () => {
    installFetch(
      blocksPage([{ type: "media", feed_name: "news", placement: "inline" }], {
        feeds: [
          {
            name: "news",
            kind: "rss",
            url: "https://example.com/rss",
            count: 9,
          },
        ],
      }),
      {
        news: {
          name: "news",
          status: "ok" as const,
          fetched_at: null,
          items: [
            {
              title: "Live set",
              link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
              guid: "g1",
              description_html: "",
              description_text: "",
              pub_date: null,
              image: null,
            },
          ],
        },
      },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('data-youtube-id="dQw4w9WgXcQ"');
    expect(r.html).toContain('class="tlr-video-play"');
    expect(r.html).not.toContain('class="tlr-feed-link"');
  });

  // A non-video feed link is EXTERNAL (third-party source) → it opens in a new tab with
  // rel=noopener/noreferrer, so the reader never loses the site.
  it("a non-video feed link opens in a new tab (target=_blank rel=noopener)", async () => {
    installFetch(
      blocksPage([{ type: "media", feed_name: "news", placement: "inline" }], {
        feeds: [
          {
            name: "news",
            kind: "rss",
            url: "https://example.com/rss",
            count: 9,
          },
        ],
      }),
      {
        news: {
          name: "news",
          status: "ok" as const,
          fetched_at: null,
          items: [
            {
              title: "An article",
              link: "https://example.com/article",
              guid: "g1",
              description_html: "",
              description_text: "",
              pub_date: null,
              image: null,
            },
          ],
        },
      },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('class="tlr-feed-link"');
    expect(r.html).toContain('target="_blank"');
    expect(r.html).toContain('rel="noopener noreferrer"');
  });
});

// ── Finding-1 · System feed-block link is XSS-safe (Orly HIGH, BLOCKS-02) ──────
//
// The system bakes the <a> in (the author no longer owns the markup in Blocks
// mode), so the SYSTEM must vet the third-party feed `link`. These are the rows
// that would have caught the stored-XSS leak: a feed item whose `link` carries an
// unsafe scheme must NEVER reach a live href, and a hostile-shaped value must not
// break the attribute boundary. Defensive layer (renderFeedBlock → safeHref); the
// rss.py boundary blanks it too (backend test covers layer 1).

describe("Finding-1 feed link XSS", () => {
  const feedWith = (
    link: string,
    title = "Story",
    description_html = "<p>body</p>",
  ) => ({
    name: "news",
    status: "ok" as const,
    items: [
      {
        title,
        link,
        guid: "g1",
        description_html,
        description_text: "body",
        pub_date: null,
        image: null,
      },
    ],
    fetched_at: "2026-06-22T00:00:00Z",
  });
  const mediaPage = () =>
    blocksPage([{ type: "media", feed_name: "news", placement: "inline" }], {
      feeds: [
        { name: "news", kind: "rss", url: "https://example.com/rss", count: 9 },
      ],
    });

  // The exact row that catches Finding 1: each unsafe scheme must produce NO live
  // href, and never appear inside an href attribute at all.
  it.each([
    ["javascript:", "javascript:alert(document.cookie)"],
    ["data:", "data:text/html,<script>alert(1)</script>"],
    ["vbscript:", "vbscript:msgbox(1)"],
    ["protocol-relative", "//evil.example/x"],
    ["http: (non-TLS)", "http://insecure.example/x"],
  ])(
    "a %s feed link emits no live href (fails closed to plain text)",
    async (_label, link) => {
      installFetch(mediaPage(), { news: feedWith(link) });
      const r = await renderPage("http://api", "blk", req());
      // No anchor carrying the unsafe value — the title survives as plain text.
      expect(r.html).not.toContain(`href="${link}"`);
      expect(r.html).not.toContain("javascript:");
      expect(r.html).not.toContain("vbscript:");
      expect(r.html).not.toContain('href="data:');
      expect(r.html).not.toContain('href="//');
      expect(r.html).not.toContain('href="http:');
      // The title still renders (honest: we drop the bad link, not the item).
      expect(r.html).toContain("Story");
    },
  );

  it("a safe https link still renders a real anchor (no false-positive drop)", async () => {
    installFetch(mediaPage(), { news: feedWith("https://example.com/s") });
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('href="https://example.com/s"');
  });

  it("a hostile-SHAPED accepted link cannot break out of the href boundary (H7/H8 parity)", async () => {
    installFetch(mediaPage(), {
      news: feedWith('https://x/"><script>alert(1)</script>'),
    });
    const r = await renderPage("http://api", "blk", req());
    // The quote/'>' are escaped inside the attribute — no real <script> tag emitted.
    expect(r.html).not.toContain("<script>alert(1)</script>");
    expect(r.html).toContain("&quot;&gt;&lt;script&gt;");
  });

  it("a <script> in a feed title stays inert (title is escaped)", async () => {
    installFetch(mediaPage(), {
      news: feedWith("https://ok.example/x", "<script>alert(1)</script>"),
    });
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).not.toContain("<script>alert(1)</script>");
    expect(r.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("a video block renders the click-to-load facade — no iframe/script at rest (BLOCKS-12 AC-4)", async () => {
    installFetch(blocksPage([{ type: "video", youtube_id: "dQw4w9WgXcQ" }]));
    const r = await renderPage("http://api", "blk", req());
    // The poster + a real play button carrying the id, and NOTHING that contacts YouTube.
    expect(r.html).toContain('data-youtube-id="dQw4w9WgXcQ"');
    expect(r.html).toContain("i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
    expect(r.html).not.toContain("<iframe");
    expect(r.html).not.toContain("youtube.com");
    expect(r.html).not.toContain("youtube-nocookie");
  });
});

// ── AC-8 · Code block trust parity (per-block == per-page) ─────────────────────

describe("AC-8 code trust parity", () => {
  it("a single Code block produces output equivalent to a Code-mode page", async () => {
    const html = "<div class='x'>hi</div>";
    const js = "root.dataset.ready='1';";
    const scss = ".x { color: red; }";

    installFetch(blocksPage([code({ html, js, scss })]));
    const blk = await renderPage("http://api", "blk", req());

    installFetch(codePage({ slug: "blk", title: "Blocks", html, js, scss }));
    const page = await renderPage("http://api", "blk", req());

    // Scoped SCSS is identical to the per-page case (same [data-page] prefix).
    expect(blk.css).toBe(page.css);
    expect(blk.css).toContain('[data-page="blk"] .x');
    // JS is IIFE-wrapped against the same wrapper; a block's JS also gets its own scope
    // inside it (BACKLOG-0424), so parity is the page buffer's IIFE around that one scope.
    expect(blk.iife).toBe(buildIife(isolateBlockJs([{ js, block: 1 }]), "blk"));
    expect(page.iife).toBe(buildIife(js, "blk"));
    expect(blk.iife).toContain("document.querySelector('[data-page=\"blk\"]')");
    // HTML is the admin-trusted raw markup, verbatim.
    expect(blk.html).toContain(html);
  });
});

// ── AC-9 · JSON-LD parity preserved ───────────────────────────────────────────

describe("AC-9 json-ld parity", () => {
  it("ImageGallery JSON-LD from a Blocks image block parses + escapes <", async () => {
    installFetch(
      blocksPage([{ type: "image", fit: "cover", gallery_name: "event-recap" }], {
        galleries: [galleryBinding()],
      }),
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.jsonLd.length).toBe(1);
    const parsed = JSON.parse(r.jsonLd[0]);
    expect(parsed["@type"]).toBe("ImageGallery");
    // The `<`-escape guard: a literal `<` never appears unescaped in the emitted ld.
    expect(r.jsonLd[0]).not.toContain("<");
  });
});

// ── AC-10 · Honest content_mode branch (once + exhaustive) ─────────────────────

describe("AC-10 exhaustive dispatch", () => {
  it("Code mode renders the html buffer; Blocks mode renders blocks[]", async () => {
    installFetch(
      codePage({
        slug: "blk",
        html: "<p>buffer wins</p>",
        content_mode: "code",
        blocks: [section("ignored")],
      }),
    );
    const codeR = await renderPage("http://api", "blk", req());
    expect(codeR.html).toContain("buffer wins");
    expect(codeR.html).not.toContain("ignored");

    installFetch(
      blocksPage([section("blocks win")], { html: "<p>buffer ignored</p>" }),
    );
    const blkR = await renderPage("http://api", "blk", req());
    expect(blkR.html).toContain("blocks win");
    expect(blkR.html).not.toContain("buffer ignored");
  });
});

// ── DOD-5 · Honest failure (malformed/missing reference → skip + warn) ─────────

describe("DOD-5 honest failure", () => {
  it("an image block referencing a missing gallery is skipped with a warning, not a 500", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    installFetch(
      blocksPage([
        section("Before"),
        { type: "image", fit: "cover", gallery_name: "does-not-exist" },
        section("After"),
      ]),
    );
    const r = await renderPage("http://api", "blk", req());
    // The page renders the blocks it CAN; the bad block produced empty output.
    expect(r.html).toContain("Before");
    expect(r.html).toContain("After");
    expect(r.html).not.toContain("does-not-exist");
    // A warning naming the offending block was logged.
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("does-not-exist"),
    );
    warn.mockRestore();
  });

  it("an image block with neither source is skipped with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    installFetch(blocksPage([{ type: "image", fit: "cover" }, section("Survives")]));
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain("Survives");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

// ── BLOCKS-09 · composition-set dispatch (Tags · TOC · FAQ · Citations) ───────

describe("BLOCKS-09 composition dispatch", () => {
  it("Tags block renders the page's tags as hub-linked chips with the published count", async () => {
    installFetch(
      blocksPage([{ type: "tags" }], {
        tags: [{ slug: "web-design", name: "Web Design" }],
      } as never),
      {},
      [{ slug: "web-design", name: "Web Design", published_count: 3 }],
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('href="/tag/web-design"');
    expect(r.html).toContain(">3<"); // the published count
  });

  it("TOC block anchors to Section headings that carry the matching stamped id", async () => {
    installFetch(blocksPage([section("Overview"), { type: "toc" }]));
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('id="overview"'); // stamped on the <h2>
    expect(r.html).toContain('href="#overview"'); // TOC link to it
    expect(r.html).toContain("data-tlr-disclosure"); // collapsed-by-default wrapper
  });

  it("FAQ block renders an accordion and emits FAQPage JSON-LD", async () => {
    installFetch(
      blocksPage([
        {
          type: "faq",
          questions: [
            {
              type: "question",
              prompt: [{ text: "How long?" }],
              answer: [
                { type: "p", inlines: [{ type: "text", text: "A week." }] },
              ],
            },
          ],
        },
      ]),
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain("How long?");
    expect(r.html).toContain("<p>A week.</p>");
    expect(r.jsonLd.some((d) => d.includes('"FAQPage"'))).toBe(true);
  });

  it("Citations block renders a numbered source list anchored by cid", async () => {
    installFetch(
      blocksPage([
        {
          type: "citations",
          citations: [
            {
              type: "citation",
              cid: "smith-2024",
              title: "Smith 2024",
              url: "https://ex.com",
            },
          ],
        },
      ]),
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('id="cite-smith-2024"');
    expect(r.html).toContain('href="https://ex.com" target="_blank"');
  });
});

// ── BLOCKS-13 AC-01 · citations renders after the child-page nav on a pillar page ──────

describe("BLOCKS-13 AC-01 citations vs. the pillar child-page nav", () => {
  const cites = {
    type: "citations" as const,
    citations: [
      {
        type: "citation" as const,
        cid: "smith-2024",
        title: "Smith 2024",
        url: "https://ex.com",
      },
    ],
  };
  const child = {
    id: "c1",
    slug: "leaf",
    title: "Leaf",
    parent_slug: "blk",
    sort_order: 1,
    is_home: false,
    page_mode: "navigation" as const,
    nav_area: "header" as const,
    status: "published" as const,
    created_at: "2026-06-22T00:00:00Z",
    updated_at: "2026-06-22T00:00:00Z",
  };

  it("a pillar page renders the child nav BEFORE the citations block, even when the citations block is authored mid-body (not at the end)", async () => {
    // Citations block sits in the MIDDLE of the authored stack — proves the fix reorders on
    // render rather than relying on the author having put it last already.
    installFetch(
      blocksPage([section("Hub"), cites, section("Tail")], {
        children: [child],
      }),
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.isPillar).toBe(true);
    const iNav = r.html.indexOf('href="/blk/leaf"');
    const iCite = r.html.indexOf('id="cite-smith-2024"');
    expect(iNav).toBeGreaterThanOrEqual(0);
    expect(iCite).toBeGreaterThan(iNav);
    // Nothing lost — every authored section is still present.
    expect(r.html).toContain("Hub");
    expect(r.html).toContain("Tail");
  });

  it("a non-pillar page is unaffected — the citations block renders at its authored position", async () => {
    installFetch(blocksPage([section("Hub"), cites, section("Tail")]));
    const r = await renderPage("http://api", "blk", req());
    expect(r.isPillar).toBe(false);
    const iHub = r.html.indexOf("Hub");
    const iCite = r.html.indexOf('id="cite-smith-2024"');
    const iTail = r.html.indexOf("Tail");
    expect(iHub).toBeLessThan(iCite);
    expect(iCite).toBeLessThan(iTail);
  });
});

// ── BLOCKS-10 · inline citation cross-references (Section paragraph → Citations) ───────

describe("BLOCKS-10 inline citations", () => {
  // A Section whose body paragraph carries a cite atom referencing `cid`.
  const sectionWithCite = (cid: string): SectionBlock => ({
    type: "section",
    keep_narrow: false,
    headline: { type: "h2", inlines: [{ text: "Head" }] },
    content: [
      {
        type: "p",
        inlines: [
          { type: "text", text: "See " },
          { type: "cite", cite_id: cid },
          { type: "text", text: " here." },
        ],
      },
    ],
  });

  it("renders an inline [n] marker resolving to the citation, with the first-occurrence + back-link anchors", async () => {
    installFetch(
      blocksPage([
        sectionWithCite("smith-2024"),
        {
          type: "citations",
          citations: [
            {
              type: "citation",
              cid: "smith-2024",
              title: "Smith 2024",
              url: "https://ex.com",
            },
          ],
        },
      ]),
    );
    const r = await renderPage("http://api", "blk", req());
    // The inline marker links DOWN to the source, carrying the first-occurrence anchor id.
    expect(r.html).toContain('<sup class="tlr-cite-ref"');
    expect(r.html).toContain('id="cite-ref-smith-2024"');
    expect(r.html).toContain('href="#cite-smith-2024"');
    // The marker shows the DERIVED number [1] (1-based position in the citations block).
    expect(r.html).toContain("[1]</a></sup>");
    // The source <li> carries its anchor, its number, and a back-arrow up to the reference.
    expect(r.html).toContain('<li class="tlr-cite-item" id="cite-smith-2024">');
    expect(r.html).toContain(
      'class="tlr-cite-back" href="#cite-ref-smith-2024"',
    );
  });

  it("drops a DANGLING marker whose cid is not in the citations block", async () => {
    installFetch(
      blocksPage([
        sectionWithCite("ghost"), // references a cid the citations block does not define
        {
          type: "citations",
          citations: [
            { type: "citation", cid: "smith-2024", title: "Smith 2024" },
          ],
        },
      ]),
    );
    const r = await renderPage("http://api", "blk", req());
    // No inline marker at all — the dangling reference is dropped (no [n] pointing nowhere).
    expect(r.html).not.toContain('<sup class="tlr-cite-ref"');
    expect(r.html).not.toContain('href="#cite-ghost"');
    // The surrounding paragraph text still renders around the dropped marker.
    expect(r.html).toContain("See");
    expect(r.html).toContain("here.");
  });
});

// ── ADR-0041 · the module structured-data seam (BLOG-02b) ─────────────────────
//
// Core cannot name BlogPosting — it calls every installed module's `pageJsonLd` for a
// page and merges. The template registry is `{}` (the byte-clean baseline; the scaffold
// injects the blog module per-instance), so we prove the DISPATCH MECHANISM with a stub
// module registered directly on the registry — the same shape the blog module uses.
describe("ADR-0041 module structured-data seam", () => {
  const STUB_KEY = "__stub_mod__";

  beforeEach(() => {
    // The env fallback for site identity (used when site-settings has no Site Title).
    vi.stubEnv("PUBLIC_SITE_NAME", "Stub Studio");
    vi.stubEnv("PUBLIC_SITE_DOMAIN", "stub.example");
    // A stub module that claims child pages of "blog" and emits a node carrying the
    // ctx.siteName — proving core passes identity AND serializes what the module returns.
    const stub: ModuleEntry = {
      Component: () => null,
      pageJsonLd: (page, ctx) =>
        page.parentSlug === "blog"
          ? [
              {
                "@type": "StubPosting",
                headline: page.title,
                publisher: ctx.siteName,
              },
            ]
          : [],
    };
    moduleRegistry[STUB_KEY] = stub;
  });

  afterEach(() => {
    delete moduleRegistry[STUB_KEY];
  });

  it("injects the owning module's node for a claimed child page (dispatch + identity + serialize)", async () => {
    installFetch(
      codePage({ slug: "my-post", title: "My Post", parent_slug: "blog" }),
    );
    const r = await renderChildPage("http://api", "blog", "my-post", req());
    const stubDoc = r.jsonLd.find((d) => d.includes("StubPosting"));
    expect(stubDoc).toBeDefined();
    const parsed = JSON.parse(stubDoc!.replace(/\\u003c/g, "<"));
    expect(parsed).toEqual({
      "@type": "StubPosting",
      headline: "My Post",
      publisher: "Stub Studio", // site-settings 404 → env fallback (PUBLIC_SITE_NAME)
    });
  });

  it("publisher resolves from the EDITABLE Site Title, not env (Site Title = one source)", async () => {
    // The operator renamed their site → site_settings.site_title. The seam MUST use it, the
    // same source the /blog index (Blog.publisher) and the page Organization node use, so all
    // three agree. Env PUBLIC_SITE_NAME is only the fallback (Cesar's must-fix 2a).
    installFetch(
      codePage({ slug: "renamed", title: "Renamed Post", parent_slug: "blog" }),
      {},
      [],
      { site_title: "Renamed Studio" },
    );
    const r = await renderChildPage("http://api", "blog", "renamed", req());
    const parsed = JSON.parse(
      r.jsonLd.find((d) => d.includes("StubPosting"))!.replace(/\\u003c/g, "<"),
    );
    expect(parsed.publisher).toBe("Renamed Studio");
  });

  it("core serializes the module node through the shared <-escape guard", async () => {
    installFetch(
      codePage({
        slug: "x",
        title: "</script><script>alert(1)",
        parent_slug: "blog",
      }),
    );
    const r = await renderChildPage("http://api", "blog", "x", req());
    const stubDoc = r.jsonLd.find((d) => d.includes("StubPosting"))!;
    expect(stubDoc).not.toContain("</script>");
    expect(stubDoc).toContain("\\u003c/script");
    expect(() => JSON.parse(stubDoc.replace(/\\u003c/g, "<"))).not.toThrow();
  });

  it("emits nothing for a page the module does not own (child of a different pillar)", async () => {
    installFetch(
      codePage({ slug: "leaf", title: "Leaf", parent_slug: "services" }),
    );
    const r = await renderChildPage("http://api", "services", "leaf", req());
    expect(r.jsonLd.find((d) => d.includes("StubPosting"))).toBeUndefined();
  });

  // BACKLOG-0206 — og:type follows the OWNING module's node: a module that says Product makes the
  // page a product, and the cover threads through for the og:image fallback.
  it("og:type = product when the owning module emits a Product; the effective cover is threaded", async () => {
    moduleRegistry[STUB_KEY] = {
      Component: () => null,
      pageJsonLd: (page) =>
        page.parentSlug === "shop" ? [{ "@type": "Product", name: page.title }] : [],
    };
    installFetch(
      codePage({
        slug: "balm",
        title: "Balm",
        parent_slug: "shop",
        card_media_id: "cover-1",
      }),
    );
    const r = await renderChildPage("http://api", "shop", "balm", req());
    expect(r.ogType).toBe("product");
    expect(r.coverMediaId).toBe("cover-1");
  });

  it("og:type = website for a page no module claims", async () => {
    installFetch(codePage({ slug: "leaf2", title: "Leaf", parent_slug: "services" }));
    const r = await renderChildPage("http://api", "services", "leaf2", req());
    expect(r.ogType).toBe("website");
  });

  it("does not dispatch for a top-level page (posts are always children)", async () => {
    installFetch(codePage({ slug: "home2", title: "Top", parent_slug: null }));
    const r = await renderPage("http://api", "home2", req());
    expect(r.jsonLd.find((d) => d.includes("StubPosting"))).toBeUndefined();
  });
});

// ── BLOG-09 · the module server-windowed index seam ───────────────────────────
//
// A module that opts in (`windowedIndex`) has its mount children fetched ONE bounded page at a
// time from `GET /api/modules/<key>/index`, instead of the whole `PageRead.children` set being
// projected into `childPages`. Keyed on the generic flag, never a module name — a module that
// does not opt in keeps the full projection and is never probed. Proven with a stub module on
// the registry (the template registry is `{}`; the scaffold injects blog per-instance).
describe("BLOG-09 module server-windowed index seam", () => {
  const WIN_KEY = "__win_mod__";

  const modulePage = () =>
    codePage({
      slug: "blog",
      title: "Blog",
      page_mode: "module",
      module_key: WIN_KEY,
      // Two published children + one draft: the FALLBACK projection publishes-filters these; the
      // WINDOWED path ignores them entirely (the endpoint owns the published filter + order).
      children: [
        {
          id: "p1",
          slug: "post-a",
          title: "Post A",
          nav_area: "header",
          parent_slug: "blog",
          sort_order: 1,
          is_home: false,
          page_mode: "navigation",
          status: "published",
          created_at: "2026-06-01T00:00:00Z",
          updated_at: "2026-06-01T00:00:00Z",
        },
        {
          id: "p2",
          slug: "post-b",
          title: "Post B",
          nav_area: "header",
          parent_slug: "blog",
          sort_order: 2,
          is_home: false,
          page_mode: "navigation",
          status: "published",
          created_at: "2026-06-02T00:00:00Z",
          updated_at: "2026-06-02T00:00:00Z",
        },
        {
          id: "p3",
          slug: "draft-c",
          title: "Draft C",
          nav_area: "header",
          parent_slug: "blog",
          sort_order: 3,
          is_home: false,
          page_mode: "navigation",
          status: "draft",
          created_at: "2026-06-03T00:00:00Z",
          updated_at: "2026-06-03T00:00:00Z",
        },
      ],
    });

  // Route the page read vs the windowed-index endpoint; `indexRes` decides the /index outcome.
  function installWindowFetch(page: PageRead, indexRes: () => Response) {
    const seen: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/modules/") && url.includes("/index")) {
        seen.push(url);
        return indexRes();
      }
      if (url.includes("/api/site-settings"))
        return new Response("nf", { status: 404 });
      if (url.includes("/api/tags")) return new Response("[]", { status: 200 });
      return new Response(JSON.stringify(page), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    return seen;
  }

  afterEach(() => {
    delete moduleRegistry[WIN_KEY];
  });

  it("windowed module: mount gets the endpoint slice + total + pageSize (not the child set)", async () => {
    moduleRegistry[WIN_KEY] = { Component: () => null, windowedIndex: true };
    installWindowFetch(
      modulePage(),
      () =>
        new Response(
          JSON.stringify({
            items: [
              {
                slug: "w1",
                title: "Windowed 1",
                created_at: "2026-07-01T00:00:00Z",
                updated_at: "2026-07-01T00:00:00Z",
              },
            ],
            total: 42,
            page: 1,
            page_size: 10,
          }),
          { status: 200 },
        ),
    );
    const r = await renderPage("http://api", "blog", req());
    // The SLICE came from the endpoint, NOT the projected children (which were post-a/post-b).
    expect(r.moduleChildren.map((c) => c.slug)).toEqual(["w1"]);
    expect(r.moduleChildrenTotal).toBe(42);
    expect(r.moduleChildrenPageSize).toBe(10);
  });

  it("BACKLOG-0128 — a windowed page's ItemList numbers from its offset and states the whole list's size", async () => {
    moduleRegistry[WIN_KEY] = { Component: () => null, windowedIndex: true };
    installWindowFetch(
      modulePage(),
      () =>
        new Response(
          JSON.stringify({
            items: [
              {
                slug: "w21",
                title: "Post 21",
                created_at: "2026-07-01T00:00:00Z",
                updated_at: "2026-07-01T00:00:00Z",
              },
              {
                slug: "w22",
                title: "Post 22",
                created_at: "2026-07-02T00:00:00Z",
                updated_at: "2026-07-02T00:00:00Z",
              },
            ],
            total: 42,
            page: 3,
            page_size: 10,
          }),
          { status: 200 },
        ),
    );
    const r = await renderPage(
      "http://api",
      "blog",
      new Request("https://x.example/blog?page=3"),
    );
    const list = r.jsonLd
      .map((d) => JSON.parse(d))
      .map(collectionList)
      .find((d) => d["@type"] === "ItemList");
    expect(list).toBeDefined();
    // Page 3 of 10-per-page starts at 21; the list has 42 items in all, not 2.
    expect(
      list.itemListElement.map((i: { position: number }) => i.position),
    ).toEqual([21, 22]);
    expect(list.numberOfItems).toBe(42);
  });

  it("BACKLOG-0128 — positions follow the page the endpoint SERVED, not the one requested (it clamps)", async () => {
    moduleRegistry[WIN_KEY] = { Component: () => null, windowedIndex: true };
    installWindowFetch(
      modulePage(),
      () =>
        new Response(
          JSON.stringify({
            items: [
              {
                slug: "w41",
                title: "Post 41",
                created_at: "2026-07-01T00:00:00Z",
                updated_at: "2026-07-01T00:00:00Z",
              },
              {
                slug: "w42",
                title: "Post 42",
                created_at: "2026-07-02T00:00:00Z",
                updated_at: "2026-07-02T00:00:00Z",
              },
            ],
            total: 42,
            page: 5, // the endpoint clamped ?page=999 to the last real page
            page_size: 10,
          }),
          { status: 200 },
        ),
    );
    const r = await renderPage(
      "http://api",
      "blog",
      new Request("https://x.example/blog?page=999"),
    );
    const list = r.jsonLd
      .map((d) => JSON.parse(d))
      .map(collectionList)
      .find((d) => d["@type"] === "ItemList");
    expect(
      list.itemListElement.map((i: { position: number }) => i.position),
    ).toEqual([41, 42]);
  });

  it("windowed module: forwards the request's ?page to the endpoint", async () => {
    moduleRegistry[WIN_KEY] = { Component: () => null, windowedIndex: true };
    const seen = installWindowFetch(
      modulePage(),
      () =>
        new Response(
          JSON.stringify({ items: [], total: 0, page: 3, page_size: 10 }),
          { status: 200 },
        ),
    );
    await renderPage(
      "http://api",
      "blog",
      new Request("https://x.example/blog?page=3"),
    );
    expect(seen.some((u) => u.includes("page=3"))).toBe(true);
  });

  it("windowed module: forwards the request's ?tag to the endpoint (server-side filter)", async () => {
    // The blog tag chips (`/blog?tag=X`) are a NO-JS server-side filter: core relays the tag to
    // the windowed /index fetch so the SSR slice is the FILTERED set. The param is url-encoded.
    moduleRegistry[WIN_KEY] = { Component: () => null, windowedIndex: true };
    const seen = installWindowFetch(
      modulePage(),
      () =>
        new Response(
          JSON.stringify({ items: [], total: 0, page: 1, page_size: 10 }),
          { status: 200 },
        ),
    );
    await renderPage(
      "http://api",
      "blog",
      new Request("https://x.example/blog?tag=wood%20fire"),
    );
    expect(seen.some((u) => u.includes("tag=wood%20fire"))).toBe(true);
  });

  it("windowed module: forwards ALL repeated ?tag values (additive/OR filter), de-duped", async () => {
    // The additive tag chips (`/blog?tag=a&tag=b`) union at the backend; core relays EVERY value
    // as its own `&tag=`, generically (no module name), de-duping repeats.
    moduleRegistry[WIN_KEY] = { Component: () => null, windowedIndex: true };
    const seen = installWindowFetch(
      modulePage(),
      () =>
        new Response(
          JSON.stringify({ items: [], total: 0, page: 1, page_size: 10 }),
          { status: 200 },
        ),
    );
    await renderPage(
      "http://api",
      "blog",
      new Request(
        "https://x.example/blog?tag=wood-fire&tag=cocktails&tag=wood-fire",
      ),
    );
    const url = seen.find((u) => u.includes("tag="))!;
    expect(url).toContain("tag=wood-fire");
    expect(url).toContain("tag=cocktails");
    // De-duped: `tag=wood-fire` appears exactly once despite the repeat in the request.
    expect(url.split("tag=wood-fire").length - 1).toBe(1);
  });

  it("windowed module: no ?tag → the endpoint URL carries no tag param (unfiltered window)", async () => {
    moduleRegistry[WIN_KEY] = { Component: () => null, windowedIndex: true };
    const seen = installWindowFetch(
      modulePage(),
      () =>
        new Response(
          JSON.stringify({ items: [], total: 0, page: 1, page_size: 10 }),
          { status: 200 },
        ),
    );
    await renderPage("http://api", "blog", req());
    expect(seen.every((u) => !u.includes("tag="))).toBe(true);
  });

  it("windowed module: an endpoint miss falls back to the full published-child projection", async () => {
    moduleRegistry[WIN_KEY] = { Component: () => null, windowedIndex: true };
    installWindowFetch(
      modulePage(),
      () => new Response("nope", { status: 404 }),
    );
    const r = await renderPage("http://api", "blog", req());
    // Fallback = the published children only (draft-c excluded), total/pageSize unset.
    expect(r.moduleChildren.map((c) => c.slug)).toEqual(["post-a", "post-b"]);
    expect(r.moduleChildrenTotal).toBeUndefined();
    expect(r.moduleChildrenPageSize).toBeUndefined();
  });

  // BACKLOG-0207 — the module's `indexView` decides what a filtered view IS; core applies it.
  const windowWith = (navTags: { slug: string; name: string; count: number }[]) => () =>
    new Response(
      JSON.stringify({ items: [], total: 0, page: 1, page_size: 10, nav_tags: navTags }),
      { status: 200 },
    );

  it("BACKLOG-0207 — a view the module calls notFound is an honest 404, not a soft 200", async () => {
    const calls: unknown[] = [];
    moduleRegistry[WIN_KEY] = {
      Component: () => null,
      windowedIndex: true,
      indexView: (input) => {
        calls.push(input);
        return { notFound: true };
      },
    };
    installWindowFetch(modulePage(), windowWith([{ slug: "podcast", name: "Podcast", count: 3 }]));
    const thrown = await renderPage(
      "http://api",
      "blog",
      new Request("https://clienttest.example/blog?tag=nope-dead"),
    ).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).status).toBe(404);
    // The hook was told the request's filter, the served page and the set's vocabulary.
    expect(calls).toEqual([
      {
        pageSlug: "blog",
        pageTitle: "Blog",
        filterTags: ["nope-dead"],
        page: 1,
        navTags: [{ slug: "podcast", name: "Podcast", count: 3 }],
      },
    ]);
  });

  it("BACKLOG-0207 — a live view's title/description/canonical ride the loader data", async () => {
    moduleRegistry[WIN_KEY] = {
      Component: () => null,
      windowedIndex: true,
      indexView: () => ({
        title: "Blog: Podcast",
        description: "3 posts tagged Podcast, newest first.",
        canonicalPath: "/blog?tag=podcast",
      }),
    };
    installWindowFetch(modulePage(), windowWith([{ slug: "podcast", name: "Podcast", count: 3 }]));
    const r = await renderPage(
      "http://api",
      "blog",
      new Request("https://clienttest.example/blog?tag=podcast"),
    );
    expect(r.moduleIndexView).toEqual({
      title: "Blog: Podcast",
      description: "3 posts tagged Podcast, newest first.",
      canonicalPath: "/blog?tag=podcast",
    });
    expect(r.title).toBe("Blog"); // the page's own title is untouched; the route applies the view
  });

  it("BACKLOG-0207 — no window (endpoint miss) → no view and no 404: nothing to judge by", async () => {
    let called = false;
    moduleRegistry[WIN_KEY] = {
      Component: () => null,
      windowedIndex: true,
      indexView: () => {
        called = true;
        return { notFound: true };
      },
    };
    installWindowFetch(modulePage(), () => new Response("nope", { status: 500 }));
    const r = await renderPage(
      "http://api",
      "blog",
      new Request("https://clienttest.example/blog?tag=podcast"),
    );
    expect(called).toBe(false);
    expect(r.moduleIndexView).toBeUndefined();
  });

  it("non-windowed module: keeps the full projection and never probes the endpoint", async () => {
    moduleRegistry[WIN_KEY] = { Component: () => null }; // no windowedIndex flag
    const seen = installWindowFetch(
      modulePage(),
      () => new Response("unused", { status: 200 }),
    );
    const r = await renderPage("http://api", "blog", req());
    expect(r.moduleChildren.map((c) => c.slug)).toEqual(["post-a", "post-b"]);
    expect(r.moduleChildrenTotal).toBeUndefined();
    expect(seen).toEqual([]); // the /index endpoint was never called
  });
});

// ── ADR-0046 §1 · the module BODY-render seam (ECOM-E2) ───────────────────────
//
// Core cannot name the product template — it calls every installed module's `pageBody`
// for a CHILD page and the first non-null result SUBSTITUTES for the assembled body. As
// with the JSON-LD seam above, the template registry is `{}` (the byte-clean baseline),
// so we prove the DISPATCH MECHANISM with stub modules registered directly — the same
// shape a real module uses.
// The three ADR-0046 seam describes below claim the pillar slug "gear", and deliberately
// avoid any slug a shipped module mounts on.
//
// That is load-bearing, not cosmetic. These tests register a STUB module and assert core's
// seam behaviour. In the framework repo `moduleRegistry` is empty, so any slug works — but
// in a SCAFFOLDED INSTANCE the real modules are registered too, and a module claims every
// child of its own pillar. A fixture page parented to a REAL module's pillar is therefore
// claimed by BOTH the stub and the real module, which then fetches the stub's synthetic
// payload, fails to find the fields its own read schema carries, and takes the render down
// before the assertion is reached.
//
// Every one of these tests passed in the framework tree and failed in the instance for
// exactly that reason (found by the PP-14 truth-pass, 2026-07-20). Use a pillar slug no real
// module claims. If a future module ever claims "gear", change it again.
describe("ADR-0046 module page-body seam", () => {
  const KEY_A = "__stub_body_a__";
  const KEY_B = "__stub_body_b__";

  afterEach(() => {
    delete moduleRegistry[KEY_A];
    delete moduleRegistry[KEY_B];
  });

  /** A stub that claims children of `pillar` and renders `render` with the ctx. */
  const claimer = (
    pillar: string,
    render: (
      ctx: Parameters<NonNullable<ModuleEntry["pageBody"]>>[1],
      title: string,
    ) => string,
  ): ModuleEntry => ({
    Component: () => null,
    pageBody: async (page, ctx) =>
      page.parentSlug === pillar ? render(ctx, page.title) : null,
  });

  it("substitutes the assembled body with the claiming module's string", async () => {
    moduleRegistry[KEY_A] = claimer(
      "gear",
      (ctx, title) => ctx.html`<div class="stub">${title}</div>`,
    );
    installFetch(
      codePage({ slug: "widget", title: "Widget", parent_slug: "gear" }),
    );
    const r = await renderChildPage("http://api", "gear", "widget", req());
    expect(r.html).toBe(`<div class="stub">Widget</div>`);
    expect(r.html).not.toContain("About ClientTest"); // the core-assembled body is gone
  });

  // ── ECOM-PDP-01 · the lead's OPENING and REMAINDER on the render context ──────────────
  //
  // Two more views of the lead section, beside leadBlockHtml/bodyWithoutLeadHtml: the first
  // two content nodes before any sub-heading, one rendered part each with its plain text;
  // and the section's headline + everything after. A module places the opening beside a
  // photograph and the remainder below, and the section renders once. Pinned here at the
  // seam, where the module reads it — the module's own tests take the parts as given.

  const leadWith = (content: SectionBlock["content"]): PageReadT =>
    codePage({
      slug: "widget",
      title: "Widget",
      parent_slug: "gear",
      content_mode: "blocks",
      html: "",
      blocks: [
        {
          type: "section",
          keep_narrow: false,
          headline: { type: "h2", inlines: [{ text: "Lead" }] },
          content,
        },
        section("Second"),
      ],
    });
  const inl = (text: string) => [{ type: "text" as const, text }];

  it("renderProse — module-owned Section content nodes render through core's emitter, escaped, raw-marked; empty is null", async () => {
    let seen: { html: string | null; empty: unknown; absent: unknown } | null = null;
    moduleRegistry[KEY_A] = claimer("gear", (ctx) => {
      const rendered = ctx.renderProse([
        {
          type: "p",
          inlines: [
            { type: "text", text: "Rockstar Woman", marks: ["strong"] },
            { type: "text", text: " helps <amplify>." },
          ],
        },
        { type: "ul", items: [{ type: "li", inlines: inl("Manage dryness") }] },
      ]);
      seen = {
        html: rendered ? rendered.__tlrRaw : null,
        empty: ctx.renderProse([]),
        absent: ctx.renderProse(null),
      };
      // Placed WITHOUT ctx.raw — the seam already marked it (the same contract as renderGallery).
      return ctx.html`<div class="stub">${rendered}</div>`;
    });
    installFetch(leadWith([{ type: "p", inlines: inl("Intro sentence.") }]));
    const out = await renderChildPage("http://api", "gear", "widget", req());
    expect(seen).not.toBeNull();
    const { html: rendered, empty, absent } = seen!;
    expect(rendered).toContain("<strong>Rockstar Woman</strong>");
    expect(rendered).toContain(" helps &lt;amplify&gt;."); // 0512: the tail tied
    expect(rendered).toContain("<ul");
    expect(rendered).toContain("Manage dryness");
    expect(empty).toBeNull();
    expect(absent).toBeNull();
    // It lands in the page unescaped (raw-marked by core), with the author's angle brackets escaped.
    expect(out.html).toContain("<strong>Rockstar Woman</strong>");
    expect(out.html).toContain(" helps &lt;amplify&gt;.");
  });

  it("falls through to the normal body when no module claims the page", async () => {
    moduleRegistry[KEY_A] = claimer(
      "gear",
      (ctx) => ctx.html`<div class="stub"></div>`,
    );
    installFetch(
      codePage({ slug: "leaf", title: "Leaf", parent_slug: "services" }),
    );
    const r = await renderChildPage("http://api", "services", "leaf", req());
    expect(r.html).toBe("<p>About ClientTest</p>");
  });

  // The claim is also REPORTED, not just applied: `bodyModuleKey` is what tells the chrome
  // this page is a module ITEM (its section goes in the band, its own title stays in the
  // column — 2026-07-30). A page core assembled itself must report null, or an ordinary
  // child page would silently take an item's chrome.
  it("reports the CLAIMING module on bodyModuleKey, and null when core assembled the body", async () => {
    moduleRegistry[KEY_A] = claimer(
      "gear",
      (ctx, title) => ctx.html`<div>${title}</div>`,
    );
    installFetch(
      codePage({ slug: "widget", title: "Widget", parent_slug: "gear" }),
    );
    expect(
      (await renderChildPage("http://api", "gear", "widget", req()))
        .bodyModuleKey,
    ).toBe(KEY_A);

    installFetch(
      codePage({ slug: "leaf", title: "Leaf", parent_slug: "services" }),
    );
    expect(
      (await renderChildPage("http://api", "services", "leaf", req()))
        .bodyModuleKey,
    ).toBeNull();
  });

  // BACKLOG-0505 — a claiming body that carries the page-head slot says so; the chrome then
  // draws the head there. A body without the slot, and a page core assembled, report false.
  it("reports headInBody only for a claimed body that carries the page-head slot", async () => {
    moduleRegistry[KEY_A] = claimer(
      "gear",
      (ctx, title) => `<article>${PAGE_HEAD_SLOT}` + ctx.html`<p>${title}</p>` + `</article>`,
    );
    installFetch(codePage({ slug: "widget", title: "Widget", parent_slug: "gear" }));
    const withSlot = await renderChildPage("http://api", "gear", "widget", req());
    expect(withSlot.headInBody).toBe(true);
    expect(withSlot.html).toContain(PAGE_HEAD_SLOT);

    moduleRegistry[KEY_A] = claimer("gear", (ctx, title) => ctx.html`<div>${title}</div>`);
    installFetch(codePage({ slug: "widget", title: "Widget", parent_slug: "gear" }));
    expect((await renderChildPage("http://api", "gear", "widget", req())).headInBody).toBe(false);

    installFetch(codePage({ slug: "leaf", title: "Leaf", parent_slug: "services" }));
    expect((await renderChildPage("http://api", "services", "leaf", req())).headInBody).toBe(false);
  });

  it("does not dispatch for a TOP-LEVEL page (the seam is child-page gated)", async () => {
    moduleRegistry[KEY_A] = claimer(
      "gear",
      (ctx) => ctx.html`<div class="stub"></div>`,
    );
    installFetch(codePage({ slug: "gear", title: "Shop", parent_slug: null }));
    const r = await renderPage("http://api", "gear", req());
    expect(r.html).toBe("<p>About ClientTest</p>");
  });

  it("hands the module the CORE-assembled block body as ctx.renderedBlocks (slot 5 stays core's)", async () => {
    moduleRegistry[KEY_A] = {
      Component: () => null,
      pageBody: async (page, ctx) =>
        page.parentSlug === "gear"
          ? ctx.html`<div class="wrap">${ctx.raw(ctx.renderedBlocks)}</div>`
          : null,
    };
    installFetch(
      blocksPage([section("Core Heading")], {
        slug: "widget",
        title: "Widget",
        parent_slug: "gear",
      }),
    );
    const r = await renderChildPage("http://api", "gear", "widget", req());
    // The module PLACED core's escaped Section render verbatim (not re-rendered, not
    // re-escaped): the body is core's section markup, wrapped by the module's element.
    const coreBody = `<section class="tlr-section tlr-section--lead"><h2 id="core-heading">Core Heading</h2><p>Core Heading body</p></section>`;
    expect(r.html).toBe(`<div class="wrap">${coreBody}</div>`);
  });

  it("renders a <script>-bearing module value INERT through ctx.html (AC-E2.13, Orly)", async () => {
    // The end-to-end proof of the ADR-0046 §4 trust boundary: a hostile extension value
    // interpolated by a module lands as escaped text in the real rendered body, never as
    // a live tag — through the REAL core context, not a test double.
    moduleRegistry[KEY_A] = claimer(
      "gear",
      (ctx) => ctx.html`<p>${`<script>alert(1)</script>`}</p>`,
    );
    installFetch(
      codePage({ slug: "widget", title: "Widget", parent_slug: "gear" }),
    );
    const r = await renderChildPage("http://api", "gear", "widget", req());
    expect(r.html).not.toContain("<script>");
    expect(r.html).toContain("&lt;script&gt;");
  });

  it("THROWS on a claim collision — two modules owning one body is never silently resolved", async () => {
    moduleRegistry[KEY_A] = claimer(
      "gear",
      (ctx) => ctx.html`<div class="a"></div>`,
    );
    moduleRegistry[KEY_B] = claimer(
      "gear",
      (ctx) => ctx.html`<div class="b"></div>`,
    );
    installFetch(
      codePage({ slug: "widget", title: "Widget", parent_slug: "gear" }),
    );
    await expect(
      renderChildPage("http://api", "gear", "widget", req()),
    ).rejects.toThrow(/claim collision/);
  });
});

// ── ECOM-GAL-01 · the gallery half of the body seam ───────────────────────────
//
// A module that owns a page's body places the page's PHOTO GALLERY at a FIXED slot
// (ADR-0044 slot 3) through CORE's shipped emitter, naming the binding it wants.
//
// The rows below replace AC-E2.03's. That contract handed the module the page's UNPLACED
// bindings and its one consumer rendered the first of them — so the fold was decided by
// what the author had NOT done, and placing a gallery in the body silently removed it from
// the fold (PQ-5). The module now stores WHICH gallery and asks for it by name; core
// resolves any of the page's bindings and no longer computes, or carries, "unplaced".

describe("ECOM-GAL-01 module gallery placement", () => {
  const KEY = "__stub_gallery__";

  afterEach(() => {
    delete moduleRegistry[KEY];
  });

  /** A stub standing in for a module that has STORED a gallery choice: it asks for
   *  `event-recap` by name, then places core's assembled body — so a second copy of the
   *  gallery would be visible as two. */
  const galleryClaimer = (
    chosen: string | null = "event-recap",
  ): ModuleEntry => ({
    Component: () => null,
    pageBody: async (page, ctx) => {
      if (page.parentSlug !== "gear") return null;
      const g = chosen ? ctx.renderGallery(chosen) : null;
      return (
        ctx.html`<div class="slot3">${g}</div>` +
        ctx.html`${ctx.raw(ctx.renderedBlocks)}`
      );
    },
  });

  const galleryCount = (html: string) =>
    html.split('data-gallery="event-recap"').length - 1;

  it("renders the NAMED binding through core's emitter, in slot 3", async () => {
    moduleRegistry[KEY] = galleryClaimer();
    installFetch(
      blocksPage([section("Body")], {
        slug: "widget",
        title: "Widget",
        parent_slug: "gear",
        galleries: [galleryBinding()],
      }),
    );
    const r = await renderChildPage("http://api", "gear", "widget", req());
    // CORE's gallery markup — the module composed nothing of its own from the items.
    expect(r.html).toContain(
      '<section class="tlr-gallery" data-gallery="event-recap"',
    );
    expect(r.html).toContain('<figure class="tlr-gallery-figure">');
    expect(r.html).toContain('alt="a panel talk"');
    // In slot 3 — BEFORE the core-assembled body the module placed after it.
    expect(r.html.indexOf("tlr-gallery")).toBeLessThan(
      r.html.indexOf("Body body"),
    );
    expect(galleryCount(r.html)).toBe(1);
  });

  it("renders the chosen binding EVEN WHEN an Image block also places it", async () => {
    // The behaviour change this story is: placement in the body no longer silently
    // overrides the author's choice. Two copies is the honest result of asking for both,
    // and the module's editor control DISCLOSES it ("also placed in Content") rather than
    // quietly excluding the gallery — which is the inference this replaced.
    moduleRegistry[KEY] = galleryClaimer();
    installFetch(
      blocksPage([{ type: "image", fit: "cover", gallery_name: "event-recap" }], {
        slug: "widget",
        title: "Widget",
        parent_slug: "gear",
        galleries: [galleryBinding()],
      }),
    );
    const r = await renderChildPage("http://api", "gear", "widget", req());
    expect(galleryCount(r.html)).toBe(2);
  });

  it("renders nothing for an item-less binding — honest-empty (PQ-5)", async () => {
    moduleRegistry[KEY] = galleryClaimer();
    installFetch(
      blocksPage([section("Body")], {
        slug: "widget",
        title: "Widget",
        parent_slug: "gear",
        galleries: [{ ...galleryBinding(), items: [] }],
      }),
    );
    const r = await renderChildPage("http://api", "gear", "widget", req());
    expect(galleryCount(r.html)).toBe(0);
    expect(r.html).toContain('<div class="slot3"></div>');
  });

  it("resolves a named binding in CODE mode too — the content mode no longer decides", async () => {
    moduleRegistry[KEY] = galleryClaimer();
    installFetch(
      codePage({
        slug: "widget",
        title: "Widget",
        parent_slug: "gear",
        html: "<p>authored</p>",
        galleries: [galleryBinding()],
      }),
    );
    const r = await renderChildPage("http://api", "gear", "widget", req());
    // One: the module's own slot. Under the old rule the module was offered nothing
    // at all in code mode, so a code-mode product silently had no fold gallery
    // however it was configured — that part of the fix still holds. What BIND-01
    // (2026-08-17) removed is core's OWN auto-append of an unplaced site gallery
    // into the authored body (see assembleCodeBody's comment): the authored html
    // above has no `{{gallery.NAME}}` token, so core places nothing on its own —
    // only the module's explicit choice renders.
    expect(galleryCount(r.html)).toBe(1);
  });

  it("renders nothing when the module has chosen no gallery", async () => {
    moduleRegistry[KEY] = galleryClaimer(null);
    installFetch(
      blocksPage([section("Body")], {
        slug: "widget",
        title: "Widget",
        parent_slug: "gear",
        galleries: [galleryBinding()],
      }),
    );
    const r = await renderChildPage("http://api", "gear", "widget", req());
    expect(r.html).toContain('<div class="slot3"></div>');
    expect(galleryCount(r.html)).toBe(0);
  });

  it("renderGallery returns null for a name this page has no binding for", async () => {
    moduleRegistry[KEY] = {
      Component: () => null,
      pageBody: async (page, ctx) =>
        page.parentSlug === "gear"
          ? ctx.html`<div class="slot3">${ctx.renderGallery("not-a-binding")}</div>`
          : null,
    };
    installFetch(
      codePage({ slug: "widget", title: "Widget", parent_slug: "gear" }),
    );
    const r = await renderChildPage("http://api", "gear", "widget", req());
    // Honest-empty: no chrome, no "null", no partial gallery shell.
    expect(r.html).toBe(`<div class="slot3"></div>`);
  });
});

// ── AC-E2.09 / PQ-23 · ctx.apiFetch — the preview-aware module read ───────────
//
// The editor's preview IS the public render path with ?preview=1 (D-03). Before this,
// a module's own extension read was an anonymous `fetch`, so a DRAFT product 404'd, the
// module declined to claim, and the author previewed CORE's body — a preview that does
// not show what publishes. These rows pin the fix AND its boundary: the preview posture
// is attached by core, only on a preview render, and a module cannot ask for more.

describe("AC-E2.09 ctx.apiFetch preview posture", () => {
  const KEY = "__stub_read__";
  // Path is under the STUB's OWN namespace — apiFetch is now scoped to /api/modules/<key>/
  // (A1-T7). A stub registered as `__stub_read__` may only read /api/modules/__stub_read__/*.
  const MODULE_PATH =
    "/api/modules/__stub_read__/products/00000000-0000-0000-0000-000000000001";

  interface Recorded {
    url: string;
    init?: RequestInit;
  }

  /** A fetch mock that RECORDS every call, so we can assert what core sent for the module. */
  function installRecordingFetch(
    page: PageRead,
    moduleStatus = 200,
  ): Recorded[] {
    const calls: Recorded[] = [];
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes("/api/site-settings"))
        return new Response("nf", { status: 404 });
      if (url.includes("/api/modules/")) {
        return moduleStatus === 200
          ? new Response(JSON.stringify({ name: "Widget" }), { status: 200 })
          : new Response("not found", { status: moduleStatus });
      }
      return new Response(JSON.stringify(page), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    return calls;
  }

  /** A module that reads its own extension through ctx.apiFetch and FAILS SOFT on a miss. */
  const reader = (path = MODULE_PATH, init?: RequestInit): ModuleEntry => ({
    Component: () => null,
    pageBody: async (page, ctx) => {
      if (page.parentSlug !== "gear") return null;
      const res = await ctx.apiFetch(path, init);
      if (!res.ok) return null; // the extension read 404'd → core renders normally
      const body = (await res.json()) as { name?: string };
      return ctx.html`<div class="product">${body.name ?? ""}</div>`;
    },
  });

  const productPage = () =>
    codePage({
      slug: "widget",
      title: "Widget",
      parent_slug: "gear",
      status: "draft",
    });
  const moduleCall = (calls: Recorded[]) =>
    calls.find((c) => c.url.includes("/api/modules/"))!;
  const cookieOf = (rec: Recorded) =>
    new Headers(rec.init?.headers).get("cookie");

  afterEach(() => {
    delete moduleRegistry[KEY];
  });

  it("a PUBLIC render sends NO cookie and NO preview flag (published-only, as before)", async () => {
    moduleRegistry[KEY] = reader();
    const calls = installRecordingFetch(productPage());
    await renderChildPage(
      "http://api",
      "gear",
      "widget",
      new Request("https://clienttest.example/shop/widget", {
        headers: { cookie: "tailor_session=abc" },
      }),
    );
    const call = moduleCall(calls);
    expect(call.url).not.toContain("preview=1");
    // The cookie is present on the INCOMING request and is still NOT forwarded — draft
    // visibility never rides cookie presence alone (D-03).
    expect(cookieOf(call)).toBeNull();
  });

  it("a PREVIEW render adds preview=1 and forwards the session cookie (PQ-23)", async () => {
    moduleRegistry[KEY] = reader();
    const calls = installRecordingFetch(productPage());
    const r = await renderChildPage(
      "http://api",
      "gear",
      "widget",
      new Request("https://clienttest.example/shop/widget?preview=1", {
        headers: { cookie: "tailor_session=abc" },
      }),
    );
    const call = moduleCall(calls);
    expect(call.url).toContain("preview=1");
    expect(cookieOf(call)).toBe("tailor_session=abc");
    // …and the module's body actually substituted — the preview shows what publishes.
    expect(r.html).toBe(`<div class="product">Widget</div>`);
  });

  it("FAILS SOFT when the extension read 404s — the normal body renders, never a crash", async () => {
    moduleRegistry[KEY] = reader();
    installRecordingFetch(productPage(), 404);
    const r = await renderChildPage("http://api", "gear", "widget", req());
    expect(r.html).toBe("<p>About ClientTest</p>");
  });

  it("REFUSES a write — a page render must never mutate (PQ-5)", async () => {
    moduleRegistry[KEY] = reader(MODULE_PATH, { method: "POST" });
    installRecordingFetch(productPage());
    await expect(
      renderChildPage("http://api", "gear", "widget", req()),
    ).rejects.toThrow(/read-only \(GET\/HEAD\)/);
  });

  it.each([
    ["protocol-relative", "//evil.example/steal"],
    ["absolute URL", "https://evil.example/steal"],
    ["relative path", "api/modules/__stub_read__/products/x"],
  ])(
    "REFUSES an off-backend %s path (the forwarded cookie stays on our backend)",
    async (_l, path) => {
      moduleRegistry[KEY] = reader(path);
      const calls = installRecordingFetch(productPage());
      await expect(
        renderChildPage("http://api", "gear", "widget", req()),
      ).rejects.toThrow(/same-backend absolute path/);
      expect(calls.some((c) => c.url.includes("evil.example"))).toBe(false);
    },
  );

  // A1-T7 (Orly BP-6): a module reads ONLY its own namespace. A same-backend path that
  // leaves /api/modules/<thisModule>/ — a core endpoint, another module, or a `..` escape
  // back up to one — is refused, so the forwarded operator cookie never reaches it.
  it.each([
    ["a core endpoint", "/api/users"],
    ["another module", "/api/modules/other/items/x"],
    ["a `..` escape to a core route", "/api/modules/__stub_read__/../../users"],
  ])(
    "REFUSES an out-of-namespace path (%s) — the roster/PII stays unreachable",
    async (_l, path) => {
      moduleRegistry[KEY] = reader(path);
      const calls = installRecordingFetch(productPage());
      await expect(
        renderChildPage("http://api", "gear", "widget", req()),
      ).rejects.toThrow(/scoped to "\/api\/modules\/__stub_read__\/\*"/);
      // Nothing was ever issued to the out-of-namespace target.
      expect(calls.some((c) => /\/api\/users/.test(c.url))).toBe(false);
    },
  );
});

// ── HERO-02 · the Text Hero composition ───────────────────────────────────────
//
// The loader's half of the hero: project the copy, and assemble the code slot the way a
// CodeBlock is assembled — but scoped to its OWN anchor.

// The generated contract requires the three text slots, so build from a full default
// rather than a partial that would type-check only inside this file.
const heroText = (
  over: Partial<NonNullable<PageRead["hero_text"]>> = {},
): NonNullable<PageRead["hero_text"]> => ({
  eyebrow: "",
  headline: "",
  body: "",
  cta: null,
  code: null,
  ...over,
});

describe("HERO-02 text hero", () => {
  it("projects the composition and leaves heroCode null when there is no code", async () => {
    installFetch(
      codePage({
        slug: "founder",
        hero_layout: "text_hero",
        hero_text: heroText({
          eyebrow: "From the founder",
          headline: "We built this.",
          body: "One.\n\nTwo.",
          cta: { type: "cta", label: "Read on", href: "/about" },
        }),
      }),
    );
    const r = await renderPage("http://api", "founder", req());
    expect(r.heroLayout).toBe("text_hero");
    expect(r.heroText).toEqual({
      eyebrow: "From the founder",
      headline: "We built this.",
      paragraphs: ["One.", "Two."],
      cta: { label: "Read on", href: "/about" },
    });
    expect(r.heroCode).toBeNull();
  });

  it("assembles the code slot like a CodeBlock, but on its own scope anchor", async () => {
    installFetch(
      codePage({
        slug: "quiz",
        hero_layout: "text_hero",
        hero_text: heroText({
          headline: "Not sure where to begin?",
          code: {
            type: "code",
            html: "<form class='q'></form>",
            scss: ".q { color: red; .f { color: blue; } }",
            js: "root.dataset.ready='1';",
          },
        }),
      }),
    );
    const r = await renderPage("http://api", "quiz", req());
    expect(r.heroCode).not.toBeNull();
    // Raw html verbatim — the ADR-0005 trust posture, unchanged.
    expect(r.heroCode?.html).toBe("<form class='q'></form>");
    // SCSS compiled (nesting resolved) and scoped to the HERO anchor, never [data-page].
    expect(r.heroCode?.css).toContain('[data-hero-code="quiz"] .q');
    expect(r.heroCode?.css).toContain('[data-hero-code="quiz"] .q .f');
    expect(r.heroCode?.css).not.toContain("[data-page=");
    // JS IIFE-wrapped against the same hero anchor.
    expect(r.heroCode?.iife).toContain(
      "document.querySelector('[data-hero-code=\"quiz\"]')",
    );
    // And crucially: the PAGE's own iife still targets the page wrapper. If the hero had
    // reused [data-page], this is the assertion that would have caught it.
    expect(r.iife).not.toContain("data-hero-code");
  });

  it("an unparseable hero SCSS costs its own styles, not the page", async () => {
    installFetch(
      codePage({
        slug: "broken",
        hero_layout: "text_hero",
        hero_text: heroText({
          headline: "Still here",
          code: { type: "code", html: "<div/>", js: "", scss: ".x { color: " },
        }),
      }),
    );
    const r = await renderPage("http://api", "broken", req());
    expect(r.heroCode?.css).toBe("");
    expect(r.heroCode?.html).toBe("<div/>");
    expect(r.heroText?.headline).toBe("Still here");
  });

  it("carries nothing for a page with no hero copy", async () => {
    installFetch(codePage());
    const r = await renderPage("http://api", "about", req());
    expect(r.heroText).toBeNull();
    expect(r.heroCode).toBeNull();
  });

  it("AEO — WebPage JSON-LD states the h1 the page actually carries (Madi)", async () => {
    // A Text Hero is the ONE layout where the h1 is not the page title, so `name` and the
    // page's primary heading legitimately differ. Without `headline`, an agent reading only
    // the structured data carries away a topic anchor the page never visibly asserts.
    installFetch(
      codePage({
        slug: "founder2",
        title: "From the Founder",
        meta_description: "Why every site we build is made to be handed over.",
        hero_layout: "text_hero",
        hero_text: heroText({
          headline: "Every site we build is made to be handed over.",
        }),
      }),
    );
    const r = await renderPage("http://api", "founder2", req());
    const doc = JSON.parse(r.jsonLd[0]);
    expect(doc.name).toBe("From the Founder");
    expect(doc.headline).toBe("Every site we build is made to be handed over.");
  });

  it("AEO — no headline is emitted when it would only repeat the name", async () => {
    // Padding the graph with a headline identical to the name asserts nothing and is the
    // citation-gaming line (PQ-5). Also covers every non-text_hero layout, where the h1 IS
    // the title and a `headline` would be pure duplication.
    installFetch(
      codePage({
        slug: "same",
        title: "Same Thing",
        meta_description: "d",
        hero_layout: "text_hero",
        hero_text: heroText({ headline: "Same Thing" }),
      }),
    );
    expect(
      JSON.parse((await renderPage("http://api", "same", req())).jsonLd[0])
        .headline,
    ).toBeUndefined();

    installFetch(
      codePage({
        slug: "img",
        title: "Img",
        meta_description: "d",
        hero_layout: "image_hero",
      }),
    );
    expect(
      JSON.parse((await renderPage("http://api", "img", req())).jsonLd[0])
        .headline,
    ).toBeUndefined();
  });
});

// ── MOD-09 · a module pillar renders the copy its author wrote ────────────────
//
// The module branch used to return `html: ""` — "the buffers are retained but ignored in
// module mode". The cost was a lie on the two highest-traffic pages a client instance has:
// the editor accepted copy written on `/shop` or `/blog`, saved it, reported success, and
// rendered nothing (PQ-5). It was noticed three times in five days before anyone filed it.
//
// These rows pin the fix AND the two things that must NOT change with it: an empty pillar is
// byte-for-byte what it was, and core's child-list splice stays off.

describe("MOD-09 module pillar authored copy", () => {
  const KEY = "__pillar_mod__";

  afterEach(() => {
    delete moduleRegistry[KEY];
  });

  const pillar = (over: Partial<PageReadT> = {}): PageReadT =>
    codePage({
      slug: "shop",
      title: "Shop",
      page_mode: "module",
      module_key: KEY,
      html: "",
      blocks: [],
      ...over,
    });

  it("renders a BLOCKS-mode pillar's authored sections", async () => {
    moduleRegistry[KEY] = { Component: () => null };
    installFetch(
      pillar({
        content_mode: "blocks",
        blocks: [section("Everything handmade")],
      }),
    );
    const r = await renderPage("http://api", "shop", req());
    expect(r.moduleKey).toBe(KEY);
    expect(r.html).toContain("Everything handmade");
    expect(r.html).toContain("Everything handmade body"); // 0512: the tail tied
  });

  it("renders a CODE-mode pillar's authored html, scoped css and IIFE", async () => {
    moduleRegistry[KEY] = { Component: () => null };
    installFetch(
      pillar({
        content_mode: "code",
        html: "<p>Our shop</p>",
        scss: ".x { color: red }",
        js: "x()",
      }),
    );
    const r = await renderPage("http://api", "shop", req());
    expect(r.html).toContain("<p>Our shop</p>");
    // The SAME assembler every other page uses — so scoping is not a second implementation.
    expect(r.css).toContain('[data-page="shop"] .x');
    expect(r.iife).toContain("document.querySelector('[data-page=\"shop\"]')");
  });

  it("a pillar with nothing authored assembles to an empty body", async () => {
    // The overwhelmingly common case today, and the regression guard for every existing
    // instance: this is what stops the fix from being a change to every module page.
    //
    // `iife` is deliberately NOT asserted empty. The assembler always emits its wrapper
    // — `(function(root){ })(...)` with no author statements inside — for every page in the
    // app, and asserting otherwise here would be asserting a special case that does not
    // exist. What keeps the RENDERED markup byte-for-byte unchanged is the route's own gate:
    // routes/page.tsx renders PageBody only when `html` is non-empty, and otherwise emits
    // exactly the bare `[data-page]` wrapper it emits today.
    moduleRegistry[KEY] = { Component: () => null };
    installFetch(pillar({ content_mode: "blocks", blocks: [] }));
    const r = await renderPage("http://api", "shop", req());
    expect(r.html).toBe("");
    expect(r.css).toBe("");
    expect(r.iife).not.toContain("x()");
  });

  it("does NOT splice core's child list in — the module renders its own items", async () => {
    // The one thing the early return did that had to survive. A module page's children ARE
    // the module's items; a core child-list would show every post twice.
    moduleRegistry[KEY] = { Component: () => null };
    installFetch(
      pillar({
        content_mode: "blocks",
        blocks: [section("Intro")],
        children: [
          {
            id: "c1",
            slug: "post-a",
            title: "Post A",
            nav_area: "header",
            parent_slug: "shop",
            sort_order: 1,
            is_home: false,
            page_mode: "navigation",
            status: "published",
            created_at: "2026-06-01T00:00:00Z",
            updated_at: "2026-06-01T00:00:00Z",
          },
        ],
      }),
    );
    const r = await renderPage("http://api", "shop", req());
    expect(r.isPillar).toBe(false);
    expect(r.html).not.toContain("Post A");
    // The module still gets the children through its own props.
    expect(r.moduleChildren.map((c) => c.slug)).toEqual(["post-a"]);
  });

  it("merges the body's structured data with the page's WebPage node", async () => {
    moduleRegistry[KEY] = { Component: () => null };
    installFetch(
      pillar({
        content_mode: "blocks",
        blocks: [section("Intro")],
        meta_description: "Handmade things.",
      }),
    );
    const r = await renderPage("http://api", "shop", req());
    expect(r.jsonLd.some((d) => d.includes("WebPage"))).toBe(true);
  });

  // ── BACKLOG-0128 · the mount's index as an ItemList ─────────────────────────
  //
  // /shop used to emit only the Organization node: the one page that lists every product
  // said nothing about its list. The node comes from the SAME published projection the
  // module's Component renders from, so it cannot drift from the grid.

  const parseLd = (s: string) => JSON.parse(s.replace(/\\u003c/g, "<"));

  it("AC-0128.2/.3/.4 — emits an ItemList of exactly the published children, in order, with no Offer or price", async () => {
    moduleRegistry[KEY] = { Component: () => null };
    installFetch(
      pillar({
        content_mode: "blocks",
        blocks: [],
        children: [
          {
            id: "c1",
            slug: "rockstar-woman",
            title: "Rockstar Woman",
            nav_area: "header",
            parent_slug: "shop",
            sort_order: 1,
            is_home: false,
            page_mode: "navigation",
            status: "published",
            created_at: "2026-06-01T00:00:00Z",
            updated_at: "2026-06-01T00:00:00Z",
          },
          {
            id: "c2",
            slug: "gift-box",
            title: "Gift Box",
            nav_area: "header",
            parent_slug: "shop",
            sort_order: 2,
            is_home: false,
            page_mode: "navigation",
            status: "draft",
            created_at: "2026-06-02T00:00:00Z",
            updated_at: "2026-06-02T00:00:00Z",
          },
          {
            id: "c3",
            slug: "rockstar-man",
            title: "Rockstar Man",
            nav_area: "header",
            parent_slug: "shop",
            sort_order: 3,
            is_home: false,
            page_mode: "navigation",
            status: "published",
            created_at: "2026-06-03T00:00:00Z",
            updated_at: "2026-06-03T00:00:00Z",
          },
        ],
      }),
    );
    // BACKLOG-0208 — the request arrives the way Caddy forwards it (plain http on the internal
    // hop); the ItemList's URLs must still be the site's public https address, from
    // PUBLIC_SITE_DOMAIN, never the request's origin.
    vi.stubEnv("PUBLIC_SITE_DOMAIN", "rockstarblends.com");
    const r = await renderPage(
      "http://api",
      "shop",
      new Request("http://rockstarblends.com/shop"),
    );
    const lists = r.jsonLd
      .map(parseLd)
      .map(collectionList)
      .filter((d) => d["@type"] === "ItemList");
    expect(lists).toHaveLength(1);
    const [list] = lists;
    // Published only, the grid's order, the child page URLs — the draft gift box is absent.
    expect(list.numberOfItems).toBe(2);
    expect(
      list.itemListElement.map((i: { position: number }) => i.position),
    ).toEqual([1, 2]);
    expect(list.itemListElement.map((i: { url: string }) => i.url)).toEqual([
      "https://rockstarblends.com/shop/rockstar-woman",
      "https://rockstarblends.com/shop/rockstar-man",
    ]);
    // The M10 ruling: no Offer and no price on the index; the canonical Offer lives on the page.
    const text = JSON.stringify(list);
    expect(text).not.toMatch(/"@type":"Offer"|price/);
    // The mount's other nodes are untouched — nothing else grew an ItemList.
    expect(r.moduleChildren.map((c) => c.slug)).toEqual([
      "rockstar-woman",
      "rockstar-man",
    ]);
  });

  it("AC-0128.3 — a mount whose children are all drafts emits no ItemList at all", async () => {
    moduleRegistry[KEY] = { Component: () => null };
    installFetch(
      pillar({
        content_mode: "blocks",
        blocks: [],
        children: [
          {
            id: "c2",
            slug: "gift-box",
            title: "Gift Box",
            nav_area: "header",
            parent_slug: "shop",
            sort_order: 1,
            is_home: false,
            page_mode: "navigation",
            status: "draft",
            created_at: "2026-06-02T00:00:00Z",
            updated_at: "2026-06-02T00:00:00Z",
          },
        ],
      }),
    );
    const r = await renderPage("http://api", "shop", req());
    expect(r.jsonLd.some((d) => d.includes("ItemList"))).toBe(false);
  });
});

// ── FEEDS-04 · A feed placed in a primitive ───────────────────────────────────

describe("FEEDS-04 panel placement", () => {
  const providerRecords = [
    {
      title: "Abigail Hagan MT-BC",
      link: "https://booking.example.com/staff/36/treatment/20",
      cta_label: "Book Abigail Hagan MT-BC",
      image_url: "https://cdn.example.com/a.jpg",
      services: "Initial Consultation",
      description: "Board-certified music therapist.",
    },
    {
      title: "Ethan Owens, ASDCS",
      link: "https://booking.example.com/staff/2/treatment/173",
      cta_label: "Book Ethan Owens, ASDCS",
      image_url: "",
      services: "Initial Consultation",
      description: "",
    },
  ];

  const moduleFeed = (
    records: Record<string, unknown>[] = providerRecords,
  ) => ({
    name: "consult",
    status: "ok" as const,
    items: records,
    fetched_at: "2026-08-12T00:00:00Z",
  });

  const moduleBinding = (name = "consult") => ({
    name,
    kind: "module" as const,
    module_key: "providers",
    feed_ref: "all",
    scope: "service:initial-consultation",
    count: 20,
  });

  const panelBlock = (over: Record<string, unknown> = {}) => ({
    type: "media" as const,
    feed_name: "consult",
    placement: "panel" as const,
    panel: {
      title: "Book a call",
      trigger_label: "Book a call",
      intro: "15 minutes, by video.",
    },
    ...over,
  });

  it("emits the ALT-03 mount contract — trigger, primitive, id, props", async () => {
    installFetch(blocksPage([panelBlock()], { feeds: [moduleBinding()] }), {
      consult: moduleFeed(),
    });
    const r = await renderPage("http://api", "blk", req());
    // `-0`: mount ids are now suffixed with the block's own render-loop index (John,
    // 2026-08-16) — see the "same feed twice" test below for why a bare feed-name id is
    // no longer enough.
    expect(r.html).toContain('data-tlr-opens="consult-0"');
    expect(r.html).toContain('data-tlr-primitive="side-panel"');
    expect(r.html).toContain('data-tlr-id="consult-0"');
    expect(r.html).toContain(
      `data-tlr-props='{&quot;title&quot;:&quot;Book a call&quot;}'`,
    );
    // The trigger carries the author's words, and it is a BUTTON — never an <a>, which is
    // what keeps Orly's L-1 (swallowed cmd-click on a link trigger) unreachable from here.
    expect(r.html).toMatch(
      /<button type="button" class="tlr-feed-trigger"[^>]*>Book a call<\/button>/,
    );
  });

  // John, 2026-08-16: "I wired up two instances of Stay CTA using same feed - they both
  // work, but now there's an inline version of the sidepanel pinned after second
  // instance." Root cause: the mount id was `slugifyForId(feedName)` alone, so two blocks
  // referencing the SAME feed emitted the identical `data-tlr-id` / `data-tlr-opens` pair.
  // The primitive-mount client (ALT-03 AC-2.4) correctly treats that as an accidental
  // collision — "a duplicate id resolves to the FIRST and reports the second" — which is
  // the right behaviour for an actual accident and the wrong one for two DELIBERATE,
  // independent panels: the second block's dialog never wires up and its markup sits
  // inline, static, wherever it landed in the document (exactly what John saw).
  it("two panel blocks on the SAME feed get two DIFFERENT mount ids — no collision", async () => {
    installFetch(
      blocksPage([panelBlock(), panelBlock()], { feeds: [moduleBinding()] }),
      { consult: moduleFeed() },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('data-tlr-opens="consult-0"');
    expect(r.html).toContain('data-tlr-id="consult-0"');
    expect(r.html).toContain('data-tlr-opens="consult-1"');
    expect(r.html).toContain('data-tlr-id="consult-1"');
    // Never the bare feed name alone — that IS the collision.
    expect(r.html).not.toContain('data-tlr-opens="consult"');
    expect(r.html).not.toContain('data-tlr-id="consult"');
    // Two independent triggers, two independent mounts — one of each per block.
    expect(r.html.match(/class="tlr-feed-trigger"/g)).toHaveLength(2);
    expect(r.html.match(/data-tlr-primitive="side-panel"/g)).toHaveLength(2);
  });

  it("renders row cards with each record's own link, and no scroller", async () => {
    installFetch(blocksPage([panelBlock()], { feeds: [moduleBinding()] }), {
      consult: moduleFeed(),
    });
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain("tlr-feed-rows");
    expect(r.html).toContain("tlr-feed-row");
    // A horizontal scroller inside a 440px drawer is the shape this placement exists to avoid.
    expect(r.html).not.toContain("tlr-feed-scroll");
    // Per-record links survive intact — the point of the whole feature for a booking feed.
    expect(r.html).toContain(
      "https://booking.example.com/staff/36/treatment/20",
    );
    expect(r.html).toContain(
      "https://booking.example.com/staff/2/treatment/173",
    );
  });

  it("carries NO popover ids into the mount (the duplicate-id class of bug)", async () => {
    // The enhancer COPIES a mount's innerHTML and hides the original, so both live in the
    // document. Any id inside a mount would exist twice and popovertarget would bind to the
    // hidden copy. The row card has no popover at all, which makes that unreachable rather
    // than merely avoided — assert it, because a later "let's add the intro back" would
    // reintroduce it silently.
    installFetch(blocksPage([panelBlock()], { feeds: [moduleBinding()] }), {
      consult: moduleFeed(),
    });
    const r = await renderPage("http://api", "blk", req());
    const mount = r.html.slice(r.html.indexOf("data-tlr-primitive"));
    expect(mount).not.toContain("popovertarget");
    expect(mount).not.toContain("tlr-feed-intro");
  });

  // ADR-0084 / BACKLOG-0075 — the facets are TAGS, one chip per value.
  //
  // The voice landed in 0.9.16 and the presentation could not, because one span held a whole
  // category pre-joined. These assertions are on the RENDERED string rather than on the record,
  // because "it reads as tags" is a claim about markup: a module can emit a perfect list and
  // still render one span if the card forgets to consume it.
  it("renders one facet chip per value when the module emits the *_values keys", async () => {
    // THREE values total, at the panel row's own cap (below) — this test is about the
    // *_values contract, not the cap, so it stays under it rather than exercising both at
    // once and needing to know which chip the cap happens to drop.
    installFetch(blocksPage([panelBlock()], { feeds: [moduleBinding()] }), {
      consult: moduleFeed([
        {
          title: "Abigail Hagan MT-BC",
          link: "https://booking.example.com/staff/36",
          regions: "MA",
          regions_values: ["MA"],
          services: "Initial Consultation · Assessment",
          services_values: ["Initial Consultation", "Assessment"],
        },
      ]),
    });
    const r = await renderPage("http://api", "blk", req());
    const chips = r.html.match(/<span class="tlr-feed-facet">/g) ?? [];
    expect(chips).toHaveLength(3);
    expect(r.html).toContain(`<span class="tlr-feed-facet">MA</span>`);
    expect(r.html).toContain(`<span class="tlr-feed-facet">Assessment</span>`);
    // The joined string is the AUTHOR's value and must not also print — that would be the
    // same facts twice, which is how a card ends up saying "MA · NY  MA  NY".
    expect(r.html).not.toContain("Initial Consultation · Assessment");
  });

  it("caps a panel row's facet chips at 3 and leads with the scope's own chip", async () => {
    // A panel is narrow (John, 2026-08-15); a full facet list past 3 reads as noise next to
    // the one reason a card is on this particular list. `services_lead` (feeds.py,
    // ADR-0084 family) is the renderer-owned bridge for "which value matches the scope" —
    // here set directly on the fixture rather than derived, since this layer only reads it.
    installFetch(blocksPage([panelBlock()], { feeds: [moduleBinding()] }), {
      consult: moduleFeed([
        {
          title: "Abigail Hagan MT-BC",
          link: "https://booking.example.com/staff/36",
          regions: "MA · NY",
          regions_values: ["MA", "NY"],
          services: "Initial Consultation · Assessment · Coaching",
          services_values: ["Initial Consultation", "Assessment", "Coaching"],
          services_lead: "Coaching",
        },
      ]),
    });
    const r = await renderPage("http://api", "blk", req());
    const chips = r.html.match(/<span class="tlr-feed-facet">/g) ?? [];
    expect(chips).toHaveLength(3);
    expect(r.html).toContain(`<span class="tlr-feed-facet">Coaching</span>`);
    // Leads — appears before the regions that are earlier in FACET_KEYS order, even though
    // "Coaching" was listed LAST among services.
    expect(r.html.indexOf("Coaching")).toBeLessThan(r.html.indexOf(">MA<"));
    // Capped at 3: [Coaching, MA, NY] survive; both remaining services are dropped.
    expect(r.html).not.toContain("Assessment");
    expect(r.html).not.toContain("Initial Consultation");
  });

  it("falls back per category, so a half-adopted module loses nothing", async () => {
    // Blog adopted `tags_values`; a module that has not adopted its own list must still render
    // its joined string rather than dropping the facet entirely. Per-category, not all-or-
    // nothing — an all-or-nothing fallback would silently drop the un-adopted facet.
    installFetch(blocksPage([panelBlock()], { feeds: [moduleBinding()] }), {
      consult: moduleFeed([
        {
          title: "Half adopted",
          link: "https://booking.example.com/staff/1",
          regions: "MA · NY",
          services: "Initial Consultation",
          services_values: ["Initial Consultation"],
        },
      ]),
    });
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain(`<span class="tlr-feed-facet">MA · NY</span>`);
    expect(r.html).toContain(
      `<span class="tlr-feed-facet">Initial Consultation</span>`,
    );
  });

  it("escapes markup inside a facet VALUE, and ignores a non-array *_values", async () => {
    // The list is a new value shape reaching the renderer from an untrusted open record, so it
    // gets the same escaping as everything else — and a malformed one (a string where a list
    // belongs, from a module that misread the contract) falls back rather than rendering
    // "M,A" or the word "[object Object]".
    installFetch(blocksPage([panelBlock()], { feeds: [moduleBinding()] }), {
      consult: moduleFeed([
        {
          title: "Edge",
          link: "https://booking.example.com/staff/1",
          regions: "MA",
          regions_values: "MA",
          services: "safe",
          services_values: ["<script>alert(1)</script>", "  ", "Trimmed  "],
        },
      ]),
    });
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain(`<span class="tlr-feed-facet">MA</span>`); // string → fallback
    expect(r.html).not.toContain("<script>alert(1)</script>");
    expect(r.html).toContain("&lt;script&gt;");
    // Blank entries are dropped, not rendered as empty chips.
    expect(r.html).not.toContain(`<span class="tlr-feed-facet"></span>`);
    expect(r.html).toContain(`<span class="tlr-feed-facet">Trimmed</span>`);
  });

  // ADR-0085 — a CTA Stay opens ANY feed. Both bespoke kinds used to be refused outright: the
  // media block fell back to inline, and a panel block rendered NOTHING AT ALL, so an author
  // saw a configured block and a public page with no trigger on it. John hit exactly that.
  const bespokeFeed = (
    feedType: "reviews" | "events",
    records: Record<string, unknown>[],
  ) => ({
    name: "consult",
    status: "ok" as const,
    items: records,
    fetched_at: "2026-08-12T00:00:00Z",
    feed_type: feedType,
  });
  const bespokeBinding = (feedType: "reviews" | "events") => ({
    name: "consult",
    kind: "static" as const,
    feed_type: feedType,
    count: 5,
    records: [],
  });

  it("renders a REVIEWS feed in the panel instead of dropping it", async () => {
    installFetch(
      blocksPage([panelBlock()], { feeds: [bespokeBinding("reviews")] }),
      {
        consult: bespokeFeed("reviews", [
          {
            text: "They rebuilt our site by hand.",
            rating: 5,
            author_name: "Ada Whitfield",
          },
        ]),
      },
    );
    const r = await renderPage("http://api", "blk", req());
    // The trigger and the mount exist — the two things that were silently absent.
    expect(r.html).toContain('data-tlr-opens="consult-0"');
    expect(r.html).toContain('data-tlr-primitive="side-panel"');
    // The bespoke card, with its own composition intact.
    expect(r.html).toContain("tlr-review-card");
    expect(r.html).toContain("Ada Whitfield");
    // And NO RAIL. A horizontal scroller inside a 440px drawer is the shape the original
    // refusal was actually objecting to, and the objection was right about that much.
    expect(r.html).not.toContain("tlr-reviews-scroll");
  });

  it("renders an EVENTS feed in the panel, and keeps its JSON-LD", async () => {
    installFetch(
      blocksPage([panelBlock()], { feeds: [bespokeBinding("events")] }),
      {
        consult: bespokeFeed("events", [
          {
            title: "Single Day Retreat",
            start_date: "2026-09-04T12:00:00-0400",
            end_date: "2026-09-04T18:00:00-0400",
            venue: "St. Petersburg",
          },
        ]),
      },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('data-tlr-opens="consult-0"');
    expect(r.html).toContain("tlr-event-card");
    expect(r.html).not.toContain("tlr-events-scroll");
    // The structured data travels with the RECORDS, not with the container: they are on the
    // page either way and a machine reader never opens a drawer. Skipping it for the panel
    // would make the structured data disagree with the page based on where the block sits.
    // `jsonLd` is a returned field, not injected into `html` — asserting on the html here
    // passes for the wrong reason on a page that happens to mention the word.
    expect(r.jsonLd.join("")).toContain('"@type":"Event"');
  });

  it("escapes a quote/ampersand in the panel title so props JSON cannot break the attribute", async () => {
    installFetch(
      blocksPage(
        [
          panelBlock({
            panel: {
              title: `Bloom's "care" & you`,
              trigger_label: "Open",
              intro: null,
            },
          }),
        ],
        { feeds: [moduleBinding()] },
      ),
      { consult: moduleFeed() },
    );
    const r = await renderPage("http://api", "blk", req());
    // data-tlr-props is JSON inside a SINGLE-quoted attribute: the apostrophe must be an
    // entity or it terminates the attribute and the rest becomes markup.
    expect(r.html).not.toMatch(/data-tlr-props='[^']*'[^>]*"care"/);
    expect(r.html).toContain("&#39;");
    expect(r.html).toContain("&amp;");
  });

  it("renders an author's markup in a record inert inside the panel", async () => {
    installFetch(blocksPage([panelBlock()], { feeds: [moduleBinding()] }), {
      consult: moduleFeed([
        {
          title: "<script>alert(1)</script>",
          link: "https://e.test/x",
          cta_label: "Book",
        },
      ]),
    });
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).not.toContain("<script>alert(1)</script>");
    expect(r.html).toContain("&lt;script&gt;");
  });

  it("leaves the INLINE placement exactly as it was — scroller in, mount out", async () => {
    // The regression that matters: every feed on every instance goes through this function.
    installFetch(
      blocksPage(
        [{ type: "media", feed_name: "consult", placement: "inline" }],
        {
          feeds: [moduleBinding()],
        },
      ),
      { consult: moduleFeed() },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain("tlr-feed-scroll");
    expect(r.html).toContain("tlr-feed-card");
    expect(r.html).not.toContain("data-tlr-primitive");
    expect(r.html).not.toContain("tlr-feed-trigger");
  });

  it("suppresses the feed's own headline in a panel (the panel title says it once)", async () => {
    installFetch(
      blocksPage([panelBlock()], {
        feeds: [{ ...moduleBinding(), title: "Our providers" }],
      }),
      { consult: moduleFeed() },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).not.toContain("Our providers");
  });

  // REVERSED by ADR-0085 (John, 2026-08-12: "CTA Stay should be able to pick any feed").
  //
  // This test used to assert the opposite — that a reviews feed in a panel rendered INLINE and
  // warned. That refusal cost John a home-page block that saved correctly, looked configured
  // in the editor, and rendered nothing at all on the public page, with the only explanation
  // in a server-side console line. The test is kept rather than deleted, inverted, so the
  // reversal is visible in the file that asserted the old rule.
  it("honours a panel on a reviews feed — the rail becomes a stack, no warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    installFetch(
      blocksPage([panelBlock({ feed_name: "revs" })], {
        feeds: [
          {
            name: "revs",
            kind: "static",
            feed_type: "reviews",
            count: 5,
            records: [],
          },
        ],
      }),
      {
        revs: {
          name: "revs",
          status: "ok" as const,
          items: [
            {
              author_name: "Lil",
              rating: 5,
              text: "Good",
              published_at: "2026-01-01T00:00:00Z",
            },
          ],
          fetched_at: "2026-08-12T00:00:00Z",
        },
      },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain("data-tlr-primitive");
    expect(r.html).toContain("tlr-review-card");
    expect(r.html).not.toContain("tlr-reviews-scroll");
    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining("panel placement is not supported"),
    );
    // BACKLOG-0217 — reviews in a drawer emit no standalone Review (no itemReviewed).
    expect(r.jsonLd.filter((s) => s.includes('"@type":"Review"'))).toHaveLength(0);
  });
});

// ── BACKLOG-0159 · the public feed section has an accessible name ─────────────────────
//
// A <section> with no name is not a landmark: an AT user's landmark list never had the feed,
// and `getByRole("region", { name })` could not reach it. Titled: the section names its
// sibling heading by id. Untitled: the feed's own name. Either way it is a region.

describe("BACKLOG-0159 feed region name", () => {
  const custom = (name: string, title?: string) => ({
    name,
    kind: "static" as const,
    feed_type: "custom" as const,
    count: 5,
    ...(title ? { title } : {}),
    records: [{ title: "One" }],
  });
  const data = (name: string) => ({
    name,
    status: "ok" as const,
    items: [{ title: "One" }],
    fetched_at: "2026-09-21T00:00:00Z",
  });

  it("a titled inline feed is labelled by its heading; an untitled one by its name", async () => {
    installFetch(
      blocksPage(
        [
          { type: "media", feed_name: "opening-hours", placement: "inline" },
          { type: "media", feed_name: "plain", placement: "inline" },
        ],
        { feeds: [custom("opening-hours", "Opening hours"), custom("plain")] },
      ),
      { "opening-hours": data("opening-hours"), plain: data("plain") },
    );
    const r = await renderPage("http://api", "blk", req());
    const titled = /<h2 class="tlr-gallery-title" id="([^"]+)">Opening hours<\/h2>/.exec(r.html);
    expect(titled).not.toBeNull();
    expect(r.html).toContain(
      `<section class="tlr-feed" data-feed="opening-hours" aria-labelledby="${titled![1]}">`,
    );
    expect(r.html).toContain('<section class="tlr-feed" data-feed="plain" aria-label="plain">');
  });
});

// ── ECOM-PDP-01 · the page's ONE reviews anchor ──────────────────────────────────────
//
// A product page's "18 reviews" links to `#reviews`. The renderer gives that id to the FIRST
// reviews feed placed inline, wherever the author put it, and to nothing else — so a page
// with two reviews feeds has one anchor and a valid DOM, and a feed in a panel (a stack in a
// side panel, not a section on the page) is never the target.

describe("ECOM-PDP-01 reviews anchor", () => {
  const revs = (name: string) => ({
    name,
    kind: "static" as const,
    feed_type: "reviews" as const,
    count: 5,
    records: [],
  });
  const data = (name: string) => ({
    name,
    status: "ok" as const,
    items: [
      {
        author_name: "Lil",
        rating: 5,
        text: "Good",
        published_at: "2026-01-01T00:00:00Z",
      },
    ],
    fetched_at: "2026-08-12T00:00:00Z",
  });

  it("the first inline reviews feed carries id=reviews; a second placed feed does not", async () => {
    installFetch(
      blocksPage(
        [
          section("Intro"),
          { type: "media", feed_name: "later", placement: "inline" },
          { type: "media", feed_name: "second", placement: "inline" },
        ],
        { feeds: [revs("later"), revs("second")] },
      ),
      { later: data("later"), second: data("second") },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain(
      '<section class="tlr-reviews" id="reviews" data-feed="later">',
    );
    expect(r.html).toContain(
      '<section class="tlr-reviews" data-feed="second">',
    );
    expect(r.html.split('id="reviews"')).toHaveLength(2); // exactly one
    // Below the authored section, where the author placed it — the anchor follows the feed.
    expect(r.html.indexOf('id="reviews"')).toBeGreaterThan(
      r.html.indexOf("Intro body"),
    );
  });

  // ── ECOM-REV-01 · "Add your review" + the form, on a review target only (AC-REV.01) ──
  //
  // A module says which of its pages a visitor can review (`ModuleEntry.reviewTarget`, a pure
  // predicate on the view — ecom: a child of /shop). On such a page the ANCHORED feed carries
  // the link and the side-panel form mount right after it. Everywhere else the markup is
  // byte-for-byte what it was — the link is a product thing, not a reviews-feed thing.
  describe("ECOM-REV-01 add-your-review", () => {
    const REV_KEY = "revstub";
    beforeEach(() => {
      moduleRegistry[REV_KEY] = {
        Component: () => null,
        reviewTarget: (view) => view.parentSlug === "shop",
      };
    });
    afterEach(() => {
      delete moduleRegistry[REV_KEY];
    });
    const product = (extra: Partial<PageReadT> = {}) =>
      blocksPage(
        [
          section("Intro"),
          { type: "media", feed_name: "later", placement: "inline" },
          { type: "media", feed_name: "second", placement: "inline" },
        ],
        { parent_slug: "shop", feeds: [revs("later"), revs("second")], ...extra },
      );

    it("the anchored feed on a review target carries the link and is followed by the form", async () => {
      installFetch(product(), { later: data("later"), second: data("second") });
      const r = await renderPage("http://api", "blk", req());
      const link =
        '<a class="tlr-reviews-add" href="#review-form" data-tlr-opens="review-form">Add your review</a>';
      expect(r.html.split(link)).toHaveLength(2); // once — on the anchored feed only
      expect(r.html.indexOf(link)).toBeGreaterThan(r.html.indexOf('id="reviews"'));
      expect(r.html.indexOf(link)).toBeLessThan(r.html.indexOf('data-feed="second"'));
      // The form mount, once, right after the anchored section, naming this page + feed.
      const mount =
        '<div data-tlr-primitive="side-panel" data-tlr-id="review-form" data-tlr-props=';
      expect(r.html.split(mount)).toHaveLength(2);
      expect(r.html.indexOf(mount)).toBeGreaterThan(r.html.indexOf('data-feed="later"'));
      expect(r.html.indexOf(mount)).toBeLessThan(r.html.indexOf('data-feed="second"'));
      expect(r.html).toContain(
        '<form class="tlr-review-form" method="post" action="/api/feeds/reviews" data-tlr-review-form>',
      );
      expect(r.html).toContain(
        '<input type="hidden" name="page_id" value="00000000-0000-0000-0000-000000000001">',
      );
      expect(r.html).toContain('<input type="hidden" name="feed_name" value="later">');
    });

    it("a page no module calls a review target renders the feed without the link or the form", async () => {
      installFetch(
        product({ parent_slug: "services" }),
        { later: data("later"), second: data("second") },
      );
      const r = await renderPage("http://api", "blk", req());
      expect(r.html).toContain('<section class="tlr-reviews" id="reviews" data-feed="later">');
      expect(r.html).not.toContain("tlr-reviews-add");
      expect(r.html).not.toContain('data-tlr-id="review-form"');
      expect(r.html).not.toContain("tlr-review-form");
    });

    it("§6: on a review target the anchored feed's Review nodes are NOT standalone — they reach the owning module's pageJsonLd to nest", async () => {
      let handed: readonly Record<string, unknown>[] | null = null;
      moduleRegistry[REV_KEY] = {
        Component: () => null,
        reviewTarget: (view) => view.parentSlug === "shop",
        pageJsonLd: async (view, ctx) => {
          if (view.parentSlug !== "shop") return [];
          handed = ctx.pageReviews;
          return [{ "@context": "https://schema.org", "@type": "Product", review: [...ctx.pageReviews] }];
        },
      };
      installFetch(product(), { later: data("later"), second: data("second") });
      const r = await renderPage("http://api", "blk", req());
      const standalone = r.jsonLd.filter((s) => s.includes('"@type":"Review"') && !s.includes('"Product"'));
      // The anchored feed ("later") nests under Product; the second feed emits nothing standalone
      // either (BACKLOG-0217 — a standalone Review has no itemReviewed).
      expect(standalone).toHaveLength(0);
      expect(handed).not.toBeNull();
      expect(handed!).toHaveLength(1);
      expect(handed![0]).toMatchObject({
        "@type": "Review",
        author: { "@type": "Person", name: "Lil" },
        reviewRating: { ratingValue: 5, bestRating: 5 },
        reviewBody: "Good",
      });
      expect(handed![0]).not.toHaveProperty("@context");
      // And the module's Product carries them, serialized by core.
      expect(r.jsonLd.some((s) => s.includes('"@type":"Product"') && s.includes('"name":"Lil"'))).toBe(true);
    });

    // BACKLOG-0217 (Madi F-9) — was "keeps every Review node standalone". A standalone Review has
    // no itemReviewed (a record names no product): 18 of them on rockstarblends.com's home.
    it("a page that is not a review target emits NO Review node; the cards still render", async () => {
      installFetch(product({ parent_slug: "services" }), { later: data("later"), second: data("second") });
      const r = await renderPage("http://api", "blk", req());
      expect(r.jsonLd.filter((s) => s.includes('"@type":"Review"'))).toHaveLength(0);
      expect(r.html).toContain("tlr-review");
    });

    it("?review=sent (the JS-off round trip) puts the thank-you where the form was", async () => {
      installFetch(product(), { later: data("later"), second: data("second") });
      const r = await renderPage(
        "http://api",
        "blk",
        new Request("https://clienttest.example/shop/blk?review=sent"),
      );
      expect(r.html).toContain(
        '<p class="tlr-review-form-sent" role="status">Thanks — your review is waiting to be read.</p>',
      );
      expect(r.html).not.toContain("<form class=\"tlr-review-form\"");
      expect(r.html).toContain("Add your review"); // the link stays — someone else may review
    });
  });

  it("a reviews feed in a panel is not the anchor; the next inline one is", async () => {
    installFetch(
      blocksPage(
        [
          {
            type: "media",
            feed_name: "inpanel",
            placement: "panel",
            panel: {
              title: "Reviews",
              trigger_label: "Read reviews",
              intro: "",
            },
          },
          { type: "media", feed_name: "inline", placement: "inline" },
        ],
        { feeds: [revs("inpanel"), revs("inline")] },
      ),
      { inpanel: data("inpanel"), inline: data("inline") },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain(
      '<section class="tlr-reviews" id="reviews" data-feed="inline">',
    );
    expect(r.html.split('id="reviews"')).toHaveLength(2);
  });
});

// ── M10 · the ecom PRODUCT card (openRecordFeedCard, moduleKey "ecom") ───────────────

describe("M10 product feed card — the seam", () => {
  // The product card is the ecom module's primitive since 2026-09-14 (`ModuleEntry.feedCard`,
  // `modules/ecom/frontend-react/sellable-card.ts`, tested there). Core's part of the contract
  // is the SEAM: hand the record and the image pipeline to the module that owns the feed and
  // render what comes back; without a module card, the generic card.
  const STUB_CARD = (item: { title?: string | null }) =>
    `<div class="stub-card">${item.title ?? ""}</div>`;
  beforeEach(() => {
    moduleRegistry.ecom = {
      Component: () => null,
      feedCard: (item, imageTag) => STUB_CARD(item) + imageTag("stub-img"),
    };
  });
  afterEach(() => {
    delete moduleRegistry.ecom;
  });

  const productItem = (over: Record<string, unknown> = {}) => ({
    title: "Rockstar Woman",
    link: "/shop/rockstar-woman",
    description: "A bold blend.",
    slug: "rockstar-woman",
    sellable_id: "11111111-1111-4111-8111-111111111111",
    sellable_kind: "physical_good",
    price_cents: 2400,
    price_display: "$24.00",
    from_price: false,
    availability: "InStock",
    has_variants: false,
    max_qty: 5,
    cta_label: "Add to cart",
    image_media_id: "22222222-2222-4222-8222-222222222222",
    image_url: "/api/media/22222222-2222-4222-8222-222222222222",
    ...over,
  });

  const ecomBinding = (name = "picks", feed_ref = "products") => ({
    name,
    kind: "module" as const,
    module_key: "ecom",
    feed_ref,
    count: 20,
  });

  const render = async (items: Record<string, unknown>[]) => {
    installFetch(
      blocksPage([{ type: "media", feed_name: "picks", placement: "inline" }], {
        feeds: [ecomBinding()],
      }),
      {
        picks: {
          name: "picks",
          status: "ok",
          items,
          fetched_at: "2026-09-08T00:00:00Z",
        },
      },
    );
    return renderPage("http://api", "blk", req());
  };

  it("a module that registers feedCard renders its own card, with core's image pipeline handed in", async () => {
    const r = await render([productItem()]);
    expect(r.html).toContain('<div class="stub-card">Rockstar Woman</div>');
    // The image tag core handed over: the record's media id, uncropped, through media-url.
    expect(r.html).toMatch(
      /class="stub-img" src="\/api\/media\/22222222-2222-4222-8222-222222222222\?w=400" srcset="[^"]*\?w=900 900w"/,
    );
    // The product rail is still the narrower track — that is core's, not the card's.
    expect(r.html).toContain(
      'class="tlr-slider-track tlr-feed-scroll tlr-feed-scroll--product"',
    );
    expect(r.html).not.toContain("popovertarget");
  });

  it("without a module card, a module feed record gets core's generic card", async () => {
    delete moduleRegistry.ecom;
    const r = await render([productItem()]);
    expect(r.html).not.toContain("stub-card");
    expect(r.html).toContain(
      '<span class="tlr-feed-name">Rockstar Woman</span>',
    );
  });

  it("AC-M10.06 — the provider card is untouched by the product branch", async () => {
    installFetch(
      blocksPage(
        [{ type: "media", feed_name: "consult", placement: "inline" }],
        {
          feeds: [
            {
              name: "consult",
              kind: "module" as const,
              module_key: "providers",
              feed_ref: "all",
              count: 20,
            },
          ],
        },
      ),
      {
        consult: {
          name: "consult",
          status: "ok",
          items: [
            {
              title: "Angela Fisher, PhD",
              link: "https://booking.example.com/angela",
              slug: "angela-fisher",
            },
          ],
          fetched_at: "2026-09-08T00:00:00Z",
        },
      },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('class="tlr-feed-provider"');
    expect(r.html).not.toContain("tlr-feed-product");
  });
});

// BACKLOG-0208 (Madi F-5, widened 09-24) — the event-post ImageGallery shipped
// `"contentUrl":"http://rockstarblends.com/api/media/…"` because its origin came from the
// request, which is http:// behind Caddy. Every absolute URL in JSON-LD comes from the site's
// configured domain.
describe("BACKLOG-0208 — JSON-LD URLs come from PUBLIC_SITE_DOMAIN, not the request", () => {
  afterEach(() => vi.unstubAllEnvs());

  const galleryPage = () =>
    codePage({
      slug: "gallery",
      title: "Gallery",
      html: "<p>frames</p>{{gallery.event-recap}}",
      galleries: [
        {
          name: "event-recap",
          title: "Summit 2025",
          layout: "slide",
          lightbox: true,
          items: [
            {
              media_id: "m-1",
              alt: "a panel talk",
              caption: null,
              keywords: null,
              href: null,
              credit: null,
            },
          ],
        },
      ],
    });

  it("behind the proxy (http:// request) every ImageGallery contentUrl is https://{domain}", async () => {
    vi.stubEnv("PUBLIC_SITE_DOMAIN", "rockstarblends.com");
    installFetch(galleryPage());
    const r = await renderPage(
      "http://api",
      "gallery",
      new Request("http://rockstarblends.com/gallery"),
    );
    const all = r.jsonLd.join("\n");
    expect(all).toContain(
      '"contentUrl":"https://rockstarblends.com/api/media/m-1"',
    );
    expect(all).not.toContain("http://");
  });

  it("no domain configured (dev/preview) → relative URLs, never the request's origin", async () => {
    vi.stubEnv("PUBLIC_SITE_DOMAIN", "");
    installFetch(galleryPage());
    const r = await renderPage(
      "http://api",
      "gallery",
      new Request("http://localhost:8629/gallery"),
    );
    const all = r.jsonLd.join("\n");
    expect(all).toContain('"contentUrl":"/api/media/m-1"');
    expect(all).not.toContain("localhost");
  });
});

// BACKLOG-0217 (Madi F-9) — a code-mode page with a reviews feed (the rockstarblends.com home
// shape): the cards render, and no top-level Review reaches the document.
describe("BACKLOG-0217 — no top-level Review without itemReviewed", () => {
  it("code mode: a reviews feed emits no Review node", async () => {
    installFetch(
      codePage({
        slug: "home2",
        title: "Home",
        html: "<ul>{{#feed.revs}}<li>{{author_name}}</li>{{/feed.revs}}</ul>",
        feeds: [
          { name: "revs", kind: "static", feed_type: "reviews", count: 5, records: [] },
        ],
      }),
      {
        revs: {
          name: "revs",
          status: "ok" as const,
          items: [
            { author_name: "Lil", rating: 5, text: "Good", published_at: "2026-01-01T00:00:00Z" },
          ],
          fetched_at: "2026-08-12T00:00:00Z",
        },
      } as never,
    );
    const r = await renderPage("http://api", "home2", req());
    expect(r.html).toContain("<li>"); // the feed resolved and its loop expanded
    const reviews = r.jsonLd.filter((s) => s.includes('"@type":"Review"'));
    expect(reviews).toHaveLength(0);
  });
});

// ── BACKLOG-0266 AC-2 · an article's card: the title IS the link ──────────────────────
//
// A module whose records are articles (blog) flags `feedTitleIsLink`: the reader's one action is
// to read, so the title carries the link and there is no separate CTA. Without the flag the
// record had no `cta_label` and the CTA fell back to the title, printing it twice.
describe("BACKLOG-0266 article card — the title is the link", () => {
  const ART_KEY = "art0266";
  beforeEach(() => {
    moduleRegistry[ART_KEY] = { Component: () => null, feedTitleIsLink: true };
  });
  afterEach(() => {
    delete moduleRegistry[ART_KEY];
  });

  const post = {
    title: "Culture Brewing Co. Exhibition",
    link: "/blog/culture-brewing-co-exhibition",
    description: "Paintings on the taproom wall.",
  };
  const render = async (placement: "inline" | "panel") => {
    installFetch(
      blocksPage(
        [
          {
            type: "media",
            feed_name: "latest",
            placement,
            ...(placement === "panel"
              ? { panel: { title: "Latest", trigger_label: "Latest posts", intro: "" } }
              : {}),
          },
        ],
        {
          feeds: [
            { name: "latest", kind: "module" as const, module_key: ART_KEY, feed_ref: "recent", count: 6 },
          ],
        },
      ),
      { latest: { name: "latest", status: "ok", items: [post], fetched_at: "2026-09-28T00:00:00Z" } },
    );
    return renderPage("http://api", "blk", req());
  };

  it.each(["inline", "panel"] as const)("%s: the title appears once, as the link; no CTA", async (placement) => {
    const r = await render(placement);
    expect(r.html).toContain(
      '<a class="tlr-feed-name" href="/blog/culture-brewing-co-exhibition">Culture Brewing Co. Exhibition</a>',
    );
    // One way to the post. (The title also names the "i" popover, which is not a second link.)
    expect(r.html.split('href="/blog/culture-brewing-co-exhibition"')).toHaveLength(2);
    expect(r.html).not.toContain("tlr-feed-cta");
  });

  it("a module without the flag keeps its one CTA (the providers/ecom posture is unchanged)", async () => {
    moduleRegistry[ART_KEY] = { Component: () => null };
    const r = await render("inline");
    expect(r.html).toContain('<span class="tlr-feed-name">Culture Brewing Co. Exhibition</span>');
    expect(r.html).toContain('class="tlr-feed-cta"');
  });
});

// ── BACKLOG-0513 · a pillar's child pages in the slider ───────────────────────────────
//
// Core's `pages → children` source is not a vendored module (no registry entry), and a page is
// read like an article: the existing open-record card in the existing slider, the title as its
// one link, the cover from `image_media_id`.
describe("BACKLOG-0513 child pages feed: the existing slider and card", () => {
  it("renders each child as a card whose title is its link, in the slider", async () => {
    const films = [
      { title: "Forging", link: "/life-chain/forging", image_media_id: "11111111-1111-4111-8111-111111111111" },
      { title: "Polishing", link: "/life-chain/polishing" },
    ];
    installFetch(
      blocksPage([{ type: "media", feed_name: "films", placement: "inline" }], {
        feeds: [
          {
            name: "films",
            kind: "module" as const,
            module_key: "pages",
            feed_ref: "children",
            scope: "pillar:22222222-2222-4222-8222-222222222222",
            count: 12,
          },
        ],
      }),
      { films: { name: "films", status: "ok", items: films, fetched_at: null } },
    );
    const r = await renderPage("http://api", "blk", req());
    expect(r.html).toContain('<a class="tlr-feed-name" href="/life-chain/forging">Forging</a>');
    expect(r.html).toContain('<a class="tlr-feed-name" href="/life-chain/polishing">Polishing</a>');
    expect(r.html).not.toContain("tlr-feed-cta");
    expect(r.html).toContain("/api/media/11111111-1111-4111-8111-111111111111");
    expect(r.html).toContain("tlr-slider");
  });
});
