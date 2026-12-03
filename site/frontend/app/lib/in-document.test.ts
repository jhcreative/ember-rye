// BACKLOG-0205 — the hydration data does not re-ship what the document already carries.
//
// Four things are pinned here, each against the shipped code path:
//   1. `withholdInDocument` empties the right fields on a DOCUMENT request only.
//   2. Through React Router's own static handler (what `handleDocumentRequest` runs), the
//      component receives the SAME object the loader returned — the identity the server-side
//      resolve depends on — while what the serialiser encodes carries none of the strings.
//   3. The client reads each withheld string back out of the rendered document, and what it
//      reads re-renders byte-identically (the site IIFE's inverse, the guards' idempotence).
//   4. A representative page — the real home loader over a reviews feed, JSON-LD, SCSS and JS —
//      with before/after byte counts, so a regression shows up as a number.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createStaticHandler } from "react-router";

import {
  PAGE_FIELDS,
  SITE_LAYER_FIELDS,
  resolveInDocument,
  withholdInDocument,
} from "./in-document";
import { buildSiteIife } from "./scope-client";
import { markPageScript } from "./page-script";
import { guardInlineScript, guardInlineStyle } from "./inline-guard";
import { loader as homeLoader } from "../routes/home";
import type { components } from "./api/types.gen";

type PageRead = components["schemas"]["PageRead"];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const page = () => ({
  slug: "home",
  title: "Home",
  html: "<section><h2>Hello</h2><p>Body</p></section>",
  css: '[data-page="home"] h2{color:red}',
  iife: "(function(root){root.dataset.ok='1'})(document.querySelector('[data-page=\"home\"]'));",
  jsonLd: ['{"@type":"WebPage"}', '{"@type":"Review"}'],
  moduleIndexData: { keep: true },
});

describe("withholdInDocument", () => {
  it("a data request (client navigation) gets the full object, untouched", () => {
    const data = page();
    expect(withholdInDocument(data, PAGE_FIELDS, false)).toBe(data);
    expect(withholdInDocument(data, PAGE_FIELDS, undefined)).toBe(data);
  });

  it("a document request empties the body, css, iife and JSON-LD and marks them", () => {
    const light = withholdInDocument(page(), PAGE_FIELDS, true);
    expect(light.html).toBe("");
    expect(light.css).toBe("");
    expect(light.iife).toBe("");
    expect(light.jsonLd).toEqual([]);
    expect(light.inDocument).toEqual({
      strings: ["html", "css", "iife"],
      lists: { jsonLd: 2 },
    });
    // Everything else rides as before — a module's hydration data is what hydration needs.
    expect(light.moduleIndexData).toEqual({ keep: true });
    expect(light.title).toBe("Home");
  });

  it("an empty field is not withheld, and nothing to withhold returns the same object", () => {
    const data = {
      slug: "x",
      html: "",
      css: "",
      iife: "",
      jsonLd: [] as string[],
    };
    expect(withholdInDocument(data, PAGE_FIELDS, true)).toBe(data);
  });

  it("on the server, resolve returns the full object for the light one", () => {
    const light = withholdInDocument(page(), PAGE_FIELDS, true);
    const full = resolveInDocument(light, PAGE_FIELDS);
    expect(full.html).toBe(page().html);
    expect(full.jsonLd).toEqual(page().jsonLd);
    expect(full.inDocument).toBeNull();
  });
});

describe("through React Router's static handler (the document request path)", () => {
  it("the component's data IS the loader's object, and its serialisation carries no body", async () => {
    let returned: object | null = null;
    const handler = createStaticHandler([
      {
        id: "page",
        path: "/",
        loader: ({ context }) => {
          const ctx = context as { documentRequest?: boolean };
          returned = withholdInDocument(
            page(),
            PAGE_FIELDS,
            ctx.documentRequest,
          );
          return returned;
        },
      },
    ]);
    const result = await handler.query(new Request("https://site.example/"), {
      requestContext: { documentRequest: true },
    });
    if (result instanceof Response) throw new Error("unexpected Response");
    const data = result.loaderData.page as ReturnType<typeof page>;
    // Identity: what useLoaderData hands the component on the server.
    expect(data).toBe(returned);
    // So SSR renders every byte …
    expect(resolveInDocument(data, PAGE_FIELDS).html).toBe(page().html);
    // … and the serialiser (it encodes `loaderData`) sees none of them.
    const wire = JSON.stringify(result.loaderData);
    for (const s of [page().html, page().css, page().iife, ...page().jsonLd]) {
      expect(wire).not.toContain(s);
    }
  });
});

// A stand-in for the few DOM calls the client read-back makes. Values are what the browser
// would report for the rendered elements.
function fakeDocument(
  elements: Record<string, { innerHTML?: string; textContent?: string }>,
) {
  const querySelector = vi.fn((sel: string) => elements[sel] ?? null);
  vi.stubGlobal("document", { querySelector });
  return querySelector;
}

describe("client read-back (hydration)", () => {
  it("reads every withheld page string out of the document, once, and re-renders it identically", () => {
    const full = page();
    // What crossed the wire: the light object, decoded — no longer the server's reference.
    const wire = JSON.parse(
      JSON.stringify(withholdInDocument(full, PAGE_FIELDS, true)),
    );
    const qs = fakeDocument({
      '[data-tlr-doc="page-html"]': { innerHTML: full.html },
      '[data-tlr-doc="page-css"]': { textContent: guardInlineStyle(full.css) },
      '[data-tlr-doc="page-iife"]': {
        // As page-view renders it: the ran-mark, then the guarded IIFE (lib/page-script).
        textContent: markPageScript(guardInlineScript(full.iife)),
      },
      '[data-tlr-doc="page-jsonld-0"]': { textContent: full.jsonLd[0] },
      '[data-tlr-doc="page-jsonld-1"]': { textContent: full.jsonLd[1] },
    });
    const got = resolveInDocument(wire, PAGE_FIELDS);
    expect(got.html).toBe(full.html);
    expect(got.jsonLd).toEqual(full.jsonLd);
    // The render applies the guards again; they are idempotent, so the bytes do not move.
    expect(guardInlineStyle(got.css)).toBe(guardInlineStyle(full.css));
    expect(guardInlineScript(got.iife)).toBe(guardInlineScript(full.iife));
    // Memoised on the data object: a second render (or a recovery re-render after React has
    // touched the DOM) gets the same object without reading the DOM again.
    const calls = qs.mock.calls.length;
    expect(resolveInDocument(wire, PAGE_FIELDS)).toBe(got);
    expect(qs.mock.calls.length).toBe(calls);
  });

  it("the site layer's JS comes back unwrapped, so the re-render is byte-identical", () => {
    const layer = {
      css: ".a{color:red}</style>",
      js: "root.dataset.site='1'; // </script>",
    };
    const wire = JSON.parse(
      JSON.stringify(withholdInDocument(layer, SITE_LAYER_FIELDS, true)),
    );
    const renderedJs = guardInlineScript(buildSiteIife(layer.js));
    const renderedCss = guardInlineStyle(layer.css);
    fakeDocument({
      '[data-tlr-alteration="css"]': { textContent: renderedCss },
      '[data-tlr-alteration="js"]': { textContent: renderedJs },
    });
    const got = resolveInDocument(wire, SITE_LAYER_FIELDS);
    expect(guardInlineScript(buildSiteIife(got.js))).toBe(renderedJs);
    expect(guardInlineStyle(got.css)).toBe(renderedCss);
  });

  it("data that withheld nothing is returned as-is and never reads the DOM", () => {
    const qs = fakeDocument({});
    const data = { slug: "x", html: "<p>x</p>" };
    expect(resolveInDocument(data, PAGE_FIELDS)).toBe(data);
    expect(qs).not.toHaveBeenCalled();
  });
});

// ── A representative page, through the SHIPPED home loader ─────────────────────────────────
//
// Shaped like rockstarblends.com's home: authored sections, an inline reviews feed of 18
// reviews (the interactive module that makes the document hydrate, and 18 Review JSON-LD
// documents), page SCSS and JS. Byte counts are of JSON.stringify — the same order as React
// Router's turbo-stream encoding of these strings (both are JSON string escaping).

const reviewRecord = (i: number) => ({
  author_name: `Reviewer ${i}`,
  rating: 5,
  text:
    `Review ${i}. I have been using this for a few months and the difference in how I sleep ` +
    "and how my joints feel in the morning is real. I recommend it to every friend who asks.",
  published_at: "2026-05-01T00:00:00Z",
});

function representativeHome(): PageRead {
  const section = (n: number) => ({
    type: "section",
    keep_narrow: false,
    headline: { type: "h2", inlines: [{ text: `Section ${n}` }] },
    content: Array.from({ length: 6 }, (_, p) => ({
      type: "p",
      inlines: [
        {
          type: "text",
          text:
            `Paragraph ${n}.${p}: the botanicals, where they grow, and why each one is in ` +
            "the formula, with the research that supports it and what it does not show.",
        },
      ],
    })),
  });
  return {
    id: "00000000-0000-0000-0000-000000000009",
    slug: "home",
    title: "Home",
    parent_slug: null,
    sort_order: 0,
    is_home: true,
    page_mode: "navigation",
    nav_area: "header",
    status: "published",
    created_at: "2026-06-22T00:00:00Z",
    updated_at: "2026-06-22T00:00:00Z",
    html: "",
    js: "root.querySelectorAll('.cta').forEach(function (el) { el.dataset.ready = '1'; });",
    scss: ".cta { padding: 1rem; .label { font-weight: 600; } }\n".repeat(20),
    content_mode: "blocks",
    blocks: [
      section(1),
      section(2),
      { type: "media", feed_name: "reviews", placement: "inline" },
      {
        // Blocks mode takes its page CSS/JS from a code block (the page-level fields are Code
        // mode's), as RSB's home does.
        type: "code",
        html: '<div class="cta"><span class="label">Shop the formula</span></div>',
        scss: ".cta { padding: 1rem; .label { font-weight: 600; } }\n".repeat(
          20,
        ),
        js: "root.querySelectorAll('.cta').forEach(function (el) { el.dataset.ready = '1'; });",
      },
      section(3),
      section(4),
    ],
    layout: "child",
    hero_layout: "simple_text",
    feeds: [
      {
        name: "reviews",
        kind: "static",
        feed_type: "reviews",
        count: 18,
        records: [],
      },
    ],
    galleries: [],
    children: [],
    tags: [],
  } as unknown as PageRead;
}

function installHomeFetch() {
  const home = representativeHome();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/feeds/data")) {
        return new Response(
          JSON.stringify({
            name: "reviews",
            status: "ok",
            items: Array.from({ length: 18 }, (_, i) => reviewRecord(i + 1)),
            fetched_at: "2026-08-12T00:00:00Z",
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/tags")) return new Response("[]", { status: 200 });
      if (url.includes("/api/site-settings")) {
        return new Response(
          JSON.stringify({ feeds: home.feeds, galleries: [] }),
          {
            status: 200,
          },
        );
      }
      return new Response(JSON.stringify(home), { status: 200 });
    }),
  );
}

describe("representative page — the shipped home loader (reviews feed, JSON-LD, SCSS, JS)", () => {
  const args = (documentRequest: boolean) =>
    ({
      request: new Request("https://clienttest.example/"),
      params: {},
      context: {
        apiUrl: "http://api",
        cspNonce: "n",
        authed: false,
        publicEnhanceUrl: "/x.js",
        documentRequest,
      },
    }) as unknown as Parameters<typeof homeLoader>[0];

  it("a document request's hydration data drops the body, CSS, IIFE and JSON-LD — measured", async () => {
    installHomeFetch();
    const full = await homeLoader(args(false));
    installHomeFetch();
    const light = await homeLoader(args(true));

    // The fixture exercises what it claims: a body with a reviews feed, page CSS and JS.
    // (JSON-LD is pinned by the unit tests above rather than here: which documents a page
    // emits is other tickets' business — 0217 removes the standalone Reviews — and this test
    // must not break when that changes.)
    expect(full.html).toContain("tlr-reviews");
    expect(full.css).not.toBe("");
    expect(full.iife).not.toBe("");

    const wire = JSON.stringify(light);
    expect(wire).not.toContain(full.html.slice(0, 200));
    for (const doc of full.jsonLd) expect(wire).not.toContain(doc);
    expect(wire).not.toContain(full.css.slice(0, 80));
    expect(wire).not.toContain(full.iife.slice(0, 80));

    const before = JSON.stringify(full).length;
    const after = wire.length;
    // Recorded in BACKLOG-0205. The bound is loose on purpose: it catches the body coming
    // back, not a few bytes of drift.
    console.info(
      `BACKLOG-0205 representative home: loader data ${before} B → ${after} B`,
    );
    expect(after).toBeLessThan(before * 0.1);
  });

  it("a data request (client navigation) still ships the whole page", async () => {
    installHomeFetch();
    const data = await homeLoader(args(false));
    expect(data.html).toContain("tlr-reviews");
    expect(data.inDocument).toBeUndefined();
  });
});
