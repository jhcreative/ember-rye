import { describe, expect, it } from "vitest";

import {
  buildPostBody,
  enlargeLabel,
  POST_HEAD_SLOT,
  formatPostDate,
  renderPostFeatured,
  safeCreditHref,
  renderPostMeta,
  renderPostNav,
  renderPostTags,
  type FeaturedImage,
  type HtmlTag,
  type PostBodyInput,
} from "./blog-post-body";
import type { PostLink, PostTag } from "./blog-post-chrome";
import { PAGE_HEAD_SLOT } from "../../lib/page-head-slot";

// A faithful stand-in for core's `ctx.html` (module-render-context.ts:interpolate): a raw
// value inserts verbatim, null/undefined → "", an array joins its interpolated members, and
// every other value is HTML-escaped. Tests the template's ESCAPE DISCIPLINE with the real
// contract, not a pass-through — a value that reached the string unescaped would show here.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
function interpolate(v: unknown): string {
  if (v && typeof v === "object" && "__tlrRaw" in v) return String((v as { __tlrRaw: string }).__tlrRaw);
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map(interpolate).join("");
  return escapeHtml(String(v));
}
const html: HtmlTag = (strings, ...values) => {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += interpolate(values[i]) + strings[i + 1];
  return out;
};

const FEATURED: FeaturedImage = {
  src: "/api/media/abc?w=400&ar=1x1",
  srcSet: "/api/media/abc?w=400&ar=1x1 400w, /api/media/abc?w=900&ar=1x1 900w",
  sizes: "(max-width: 640px) 70vw, 320px",
  alt: "The Hearth Loaf",
};

function input(over: Partial<PostBodyInput> = {}): PostBodyInput {
  return {
    html,
    pillarSlug: "blog",
    byline: "Dana Okafor",
    publishedAt: "2026-07-01T12:00:00Z",
    tags: [],
    newer: null,
    older: null,
    featured: null,
    blocksHtml: { __tlrRaw: "<p>Body copy.</p>" },
    ...over,
  };
}

const TAG_A: PostTag = { slug: "plumbing", name: "Plumbing" };
const LINK_NEW: PostLink = { slug: "spring-tips", title: "Spring Tips" };
const LINK_OLD: PostLink = { slug: "autumn-tips", title: "Autumn Tips" };

describe("renderPostFeatured (featured lead image)", () => {
  it("renders a centered <figure> with the img when a featured image is present", () => {
    const out = renderPostFeatured(html, FEATURED);
    expect(out).toContain('class="tlr-post-featured"');
    expect(out).toContain('class="tlr-post-featured-img"');
    // The serve URL is attribute-escaped by `html` (& → &amp;) — correct inside an HTML attr.
    expect(out).toContain("/api/media/abc?w=400&amp;ar=1x1");
    expect(out).toContain('alt="The Hearth Loaf"');
  });

  it("honest-empty: no featured image → nothing (no broken <img>)", () => {
    expect(renderPostFeatured(html, null)).toBe("");
  });

  // BACKLOG-0204 — first paint is the final box: with a known size the <img> carries the
  // attribute pair AND the two custom properties the stylesheet turns into the loaded geometry.
  // The pair sits on the <figure> (BACKLOG-0377): the <img> inherits it, and the caption reads it
  // to wrap at the picture's width.
  it("a known size → width/height attributes and the --tlr-cover-w/-h pair", () => {
    const out = renderPostFeatured(html, { ...FEATURED, size: { width: 1613, height: 900 } });
    expect(out).toContain('width="1613" height="900"');
    expect(out).toContain('<figure class="tlr-post-featured" style="--tlr-cover-w: 1613; --tlr-cover-h: 900">');
  });

  it("no size → exactly the markup the fold had before (no attributes, no style)", () => {
    const withNull = renderPostFeatured(html, { ...FEATURED, size: null });
    const without = renderPostFeatured(html, FEATURED);
    expect(withNull).toBe(without);
    expect(without).not.toContain("width=");
    expect(without).not.toContain("style=");
  });

  it("escapes a hostile alt/src (never raw markup)", () => {
    const out = renderPostFeatured(html, { ...FEATURED, alt: '"><script>x</script>' });
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
  });
});

describe("renderPostMeta (AC-10.02 author name + date, no 'By')", () => {
  it("renders the author name and a machine-readable + human date, no 'By'", () => {
    const out = renderPostMeta(html, "Dana Okafor", "2026-07-01T12:00:00Z");
    expect(out).toContain(">Dana Okafor<");
    expect(out).not.toContain("By ");
    expect(out).toContain('datetime="2026-07-01T12:00:00Z"');
    // The human date text is present (locale-formatted; assert the year survives formatting).
    expect(out).toContain("2026");
    // Name and date share ONE meta line with a middot separator between them.
    expect(out).toContain("tlr-post-meta-sep");
  });

  it("degrades an unparseable date to no visible text but keeps the name", () => {
    const out = renderPostMeta(html, "Dana", "not-a-date");
    // No <time> node when the value can't be humanised (formatPostDate → "").
    expect(out).not.toContain("<time");
    expect(out).toContain(">Dana<");
    expect(out).not.toContain("By ");
  });

  it("escapes a hostile byline (never raw markup)", () => {
    const out = renderPostMeta(html, "<script>alert(1)</script>", "2026-07-01T12:00:00Z");
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
  });
});

describe("formatPostDate", () => {
  it("returns '' for an invalid date (no 'Invalid Date' on screen)", () => {
    expect(formatPostDate("nonsense")).toBe("");
  });
  it("formats a valid ISO date", () => {
    expect(formatPostDate("2026-07-01T12:00:00Z")).toContain("2026");
  });
});

describe("renderPostTags (AC-10.03)", () => {
  it("links each tag BACK TO THE BLOG filtered by it, never the /tag hub (BACKLOG-0199)", () => {
    const out = renderPostTags(html, "blog", [TAG_A, { slug: "hvac", name: "HVAC" }]);
    expect(out).toContain('href="/blog?tag=plumbing"');
    expect(out).toContain('href="/blog?tag=hvac"');
    expect(out).not.toContain('href="/tag/');
    expect(out).toContain(">Plumbing<");
  });
  it("honest-empty: no tags → nothing (no empty heading/list)", () => {
    expect(renderPostTags(html, "blog", [])).toBe("");
  });
  it("escapes a hostile tag name AND slug", () => {
    const out = renderPostTags(html, "blog", [{ slug: 'x"&y', name: "<b>x</b>" }]);
    expect(out).toContain("&lt;b&gt;");
    expect(out).not.toContain("<b>x</b>");
    expect(out).not.toContain('tag=x"&y');
  });
});

describe("renderPostNav (AC-10.04 prev/next, no dead links)", () => {
  it("renders both neighbours as real hrefs, newer=prev / older=next", () => {
    const out = renderPostNav(html, "blog", LINK_NEW, LINK_OLD);
    expect(out).toContain('rel="prev" href="/blog/spring-tips"');
    expect(out).toContain('rel="next" href="/blog/autumn-tips"');
  });
  it("visible label is just the direction; the post title moves to aria-label", () => {
    const out = renderPostNav(html, "blog", LINK_NEW, LINK_OLD);
    // Visible: only "Newer" / "Older" in the dir span — NOT the post title text.
    expect(out).toContain('class="tlr-post-nav-dir">Newer<');
    expect(out).toContain('class="tlr-post-nav-dir">Older<');
    // The title is preserved for assistive tech on aria-label, never in a visible span.
    expect(out).toContain('aria-label="Newer post: Spring Tips"');
    expect(out).toContain('aria-label="Older post: Autumn Tips"');
    expect(out).not.toContain("tlr-post-nav-title");
    // The direction arrows are kept (decorative).
    expect(out).toContain('class="tlr-post-nav-arrow" aria-hidden="true">←<');
    expect(out).toContain('class="tlr-post-nav-arrow" aria-hidden="true">→<');
  });
  it("absent side renders a spacer, never a dead link", () => {
    const out = renderPostNav(html, "blog", LINK_NEW, null);
    expect(out).toContain('href="/blog/spring-tips"');
    expect(out).toContain("tlr-post-nav-spacer");
    // Only one anchor.
    expect(out.match(/<a /g)?.length).toBe(1);
  });
  it("honest-empty: both ends absent → no nav at all", () => {
    expect(renderPostNav(html, "blog", null, null)).toBe("");
  });
  it("escapes a hostile neighbour title (in the aria-label)", () => {
    const out = renderPostNav(html, "blog", { slug: "s", title: "<i>t</i>" }, null);
    expect(out).toContain("&lt;i&gt;");
    expect(out).not.toContain("<i>t</i>");
  });
});

describe("buildPostBody (AC-10.01 structural order)", () => {
  it("emits meta → cover → body → tags → nav in order (the PHONE order, BACKLOG-0179; tags at the foot), a feature post wrapped in <article class=tlr-post--feature tlr-layout-wide>", () => {
    const out = buildPostBody(
      input({ featured: FEATURED, tags: [TAG_A], newer: LINK_NEW, older: LINK_OLD, feature: true }),
    );
    expect(out.startsWith('<article class="tlr-post tlr-post--feature tlr-layout-wide">')).toBe(true);
    expect(out.endsWith("</article>")).toBe(true);
    // Order by index-of. The DOM is the phone order — h1 (core's), byline/date, cover, body;
    // the desktop fold is a grid over these same nodes (blog-post.scss), never a reorder.
    const iFeat = out.indexOf("tlr-post-featured");
    const iMeta = out.indexOf("tlr-post-meta");
    const iTags = out.indexOf("tlr-post-tags");
    const iBody = out.indexOf('class="tlr-post-body"');
    const iNav = out.indexOf("tlr-post-nav");
    expect(iMeta).toBeGreaterThan(-1);
    expect(iMeta).toBeLessThan(iFeat);
    expect(iFeat).toBeLessThan(iBody);
    expect(iBody).toBeLessThan(iTags);
    expect(iTags).toBeLessThan(iNav);
    // ONE tag row, at every width (BACKLOG-0199) — the mobile drawer that carried a second copy
    // of the same links is gone.
    expect(out).not.toContain("tlr-post-tagdrawer");
  });

  // BACKLOG-0403 — the fold is the FEATURE template's. John, 2026-10-08: podcast and botanicals
  // "get the one template, the rest get core template with no overrides".
  it("a post with no flagged tag gets the plain article: no feature class, no wide column", () => {
    for (const feature of [false, undefined]) {
      const out = buildPostBody(input({ featured: FEATURED, tags: [TAG_A], feature }));
      expect(out.startsWith('<article class="tlr-post">')).toBe(true);
      expect(out).not.toContain("tlr-post--feature");
      expect(out).not.toContain("tlr-layout-wide");
      // The same nodes in the same order — only the fold's switch is absent.
      expect(out.indexOf("tlr-post-meta")).toBeLessThan(out.indexOf("tlr-post-featured"));
    }
  });

  it("a feature post carries tlr-post--feature exactly once, on the article", () => {
    const out = buildPostBody(input({ tags: [TAG_A], feature: true }));
    expect(out.match(/tlr-post--feature/g)?.length).toBe(1);
  });

  it("no related-posts section is ever emitted (removed 2026-07-28)", () => {
    const out = buildPostBody(
      input({ tags: [TAG_A], newer: LINK_NEW, older: LINK_OLD }),
    );
    expect(out).not.toContain("tlr-post-related");
    expect(out).not.toContain("Related posts");
  });

  it("emits NO <h1> (the title is core's — no double-h1)", () => {
    expect(buildPostBody(input())).not.toContain("<h1");
  });

  it("no featured image → no <figure>, the meta line leads", () => {
    const out = buildPostBody(input({ featured: null }));
    expect(out).not.toContain("tlr-post-featured");
    expect(out).toContain("tlr-post-meta");
  });

  it("places the core-rendered block body verbatim (ctx.raw insert)", () => {
    const out = buildPostBody(input({ blocksHtml: { __tlrRaw: "<p>Kept &amp; safe.</p>" } }));
    expect(out).toContain("<p>Kept &amp; safe.</p>"); // inserted verbatim, not re-escaped
  });

  it("a wholly-empty post still renders meta + an (empty) body wrapper, no tags/nav", () => {
    const out = buildPostBody(input({ blocksHtml: { __tlrRaw: "   " } }));
    expect(out).toContain("tlr-post-meta");
    expect(out).toContain('class="tlr-post-body"');
    expect(out).not.toContain("tlr-post-tags");
    expect(out).not.toContain("tlr-post-nav");
  });
});

// BACKLOG-0342 — the cover can say where it came from.
describe("renderPostFeatured — caption and credit (BACKLOG-0342)", () => {
  it("no caption and no credit renders no <figcaption> (honest-empty)", () => {
    expect(renderPostFeatured(html, FEATURED)).not.toContain("figcaption");
  });

  it("renders the caption, then the credit, linked off-site in a new tab", () => {
    const out = renderPostFeatured(html, {
      ...FEATURED,
      caption: "Cannabis sativa in flower",
      credit: "Photo: Jane Doe, CC BY 4.0",
      creditUrl: "https://creativecommons.org/licenses/by/4.0/",
    });
    expect(out).toContain('<figcaption class="tlr-post-featured-caption">');
    expect(out.indexOf("Cannabis sativa")).toBeLessThan(out.indexOf("Jane Doe"));
    expect(out).toContain(
      '<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">Photo: Jane Doe, CC BY 4.0</a>',
    );
    expect(out.endsWith("</figcaption></figure>")).toBe(true);
  });

  it("an unsafe credit link renders the credit as plain text, never an href", () => {
    for (const bad of ["javascript:alert(1)", "//evil.example", "/\\evil.example", "http://x.example"]) {
      const out = renderPostFeatured(html, { ...FEATURED, credit: "Jane", creditUrl: bad });
      expect(out).not.toContain("<a ");
      expect(out).toContain('<span class="tlr-post-featured-credit">Jane</span>');
    }
  });

  it("escapes the words (they are author text)", () => {
    const out = renderPostFeatured(html, { ...FEATURED, caption: "<img src=x onerror=1>" });
    expect(out).not.toContain("<img src=x");
  });

  it("safeCreditHref keeps https and site paths only", () => {
    expect(safeCreditHref("https://a.example/x")).toBe("https://a.example/x");
    expect(safeCreditHref("/licences")).toBe("/licences");
    expect(safeCreditHref("mailto:a@b.c")).toBeNull();
    expect(safeCreditHref("HTTPS://a.example/")).toBeNull(); // the server's case (Orly, F2)
    expect(safeCreditHref("#licence")).toBe("#licence"); // the server's allow-list (N5)
    expect(safeCreditHref("https://a.example/x y")).toBeNull();
    expect(safeCreditHref(null)).toBeNull();
  });
});

describe("renderPostFeatured — the cover lightbox control (BACKLOG-0503)", () => {
  const SIZED: FeaturedImage = { ...FEATURED, size: { width: 2000, height: 1500 }, caption: "Rose gold" };
  const ON: FeaturedImage = { ...SIZED, zoomSrc: "/api/media/abc" };

  it("on: the picture sits in a button named from its alt, carrying the original's URL", () => {
    const out = renderPostFeatured(html, ON);
    expect(out).toContain(
      '<button type="button" class="tlr-post-featured-zoom" aria-haspopup="dialog" aria-label="Enlarge: The Hearth Loaf" data-zoom-src="/api/media/abc"><img class="tlr-post-featured-img"',
    );
    // The <img> is the same element, inside; the caption stays outside the control.
    expect(out).toContain('width="2000" height="1500" alt="The Hearth Loaf" decoding="async" /></button><figcaption');
    expect(out).toContain('<figure class="tlr-post-featured" style="--tlr-cover-w: 2000; --tlr-cover-h: 1500">');
  });

  it("off: byte for byte the markup the cover had before (no zoom source, null or blank)", () => {
    const before =
      '<figure class="tlr-post-featured" style="--tlr-cover-w: 2000; --tlr-cover-h: 1500"><img class="tlr-post-featured-img" src="/api/media/abc?w=400&amp;ar=1x1" srcset="/api/media/abc?w=400&amp;ar=1x1 400w, /api/media/abc?w=900&amp;ar=1x1 900w" sizes="(max-width: 640px) 70vw, 320px" width="2000" height="1500" alt="The Hearth Loaf" decoding="async" /><figcaption class="tlr-post-featured-caption"><span class="tlr-post-featured-text">Rose gold</span></figcaption></figure>';
    expect(renderPostFeatured(html, SIZED)).toBe(before);
    expect(renderPostFeatured(html, { ...SIZED, zoomSrc: null })).toBe(before);
    expect(renderPostFeatured(html, { ...SIZED, zoomSrc: "  " })).toBe(before);
    expect(renderPostFeatured(html, FEATURED)).toBe(
      '<figure class="tlr-post-featured"><img class="tlr-post-featured-img" src="/api/media/abc?w=400&amp;ar=1x1" srcset="/api/media/abc?w=400&amp;ar=1x1 400w, /api/media/abc?w=900&amp;ar=1x1 900w" sizes="(max-width: 640px) 70vw, 320px" alt="The Hearth Loaf" decoding="async" /></figure>',
    );
  });

  it("escapes a hostile alt and zoom source on the control", () => {
    const out = renderPostFeatured(html, { ...ON, alt: '"><script>x</script>', zoomSrc: '/x" onclick="y' });
    expect(out).not.toContain("<script>");
    expect(out).toContain('aria-label="Enlarge: &quot;&gt;&lt;script&gt;x&lt;/script&gt;"');
    expect(out).toContain('data-zoom-src="/x&quot; onclick=&quot;y"');
  });

  it("the name says what the control does, then the picture; no dash (PQ-34)", () => {
    expect(enlargeLabel("A hammered ring")).toBe("Enlarge: A hammered ring");
    expect(enlargeLabel("  ")).toBe("Enlarge the cover");
  });
});

describe("buildPostBody — the image-led composition (BACKLOG-0505)", () => {
  const COVER: FeaturedImage = { ...FEATURED, size: { width: 2400, height: 1600 } };

  it("image first, then core's head slot, the byline, the body, tags and nav", () => {
    const out = buildPostBody(input({ feature: true, imageLed: true, featured: COVER, tags: [TAG_A], newer: LINK_NEW }));
    expect(out.startsWith('<article class="tlr-post tlr-post--image-led tlr-layout-wide"><figure class="tlr-post-featured"')).toBe(true);
    const order = ["tlr-post-featured", POST_HEAD_SLOT, "tlr-post-meta", "tlr-post-body", "tlr-post-tags", "tlr-post-nav"].map((m) => out.indexOf(m));
    for (let i = 1; i < order.length; i += 1) expect(order[i]).toBeGreaterThan(order[i - 1]);
    expect(out).not.toContain("tlr-post--feature");
  });

  it("the slot is core's own marker, once; the module draws no heading of its own", () => {
    expect(POST_HEAD_SLOT).toBe(PAGE_HEAD_SLOT);
    const out = buildPostBody(input({ feature: true, imageLed: true, featured: COVER }));
    expect(out.split(POST_HEAD_SLOT)).toHaveLength(2);
    expect(out).not.toMatch(/<h1/);
  });

  it("text-led, or image-led without the feature layout: today's markup, no slot", () => {
    const fold = buildPostBody(input({ feature: true, featured: COVER }));
    expect(buildPostBody(input({ feature: true, imageLed: false, featured: COVER }))).toBe(fold);
    expect(fold).not.toContain(POST_HEAD_SLOT);
    expect(buildPostBody(input({ imageLed: true, featured: COVER }))).toBe(buildPostBody(input({ featured: COVER })));
  });
});
