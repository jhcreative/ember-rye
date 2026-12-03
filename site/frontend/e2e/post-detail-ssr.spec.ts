import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";
// From the instance's merged e2e/, like admin-state (BACKLOG-0457: module specs run there).
import { solidPng } from "./png";

// BLOG-10 · post-detail SSR (AC-10.06, Finding-B). Runs on a `--module blog` instance in the
// ASSEMBLED pass (vendored) — the blog module must be installed for `/blog/{slug}` to render
// the dedicated post-detail template (the `pageBody` seam) instead of the bare core renderer.
//
// SSR IS THE POINT: every assertion reads `request.get(...).text()` — the RAW server HTML with
// NO JavaScript executed (a plain HTTP GET, the curl-JS-off proof). The byline, date, tag hub
// links, prev/next `<a href>` and related list must all be in that HTML: the template is an
// HTML STRING core injects server-side, so there is no client-only invisibility to repeat
// (the Providers-mount lesson). We seed through the CORE REST API (not fragile console
// selectors): a post is a core child page, so create/publish/tag ride /api/pages + /api/tags.
//
// One shared serial session so the per-test login limiter (5/60s) is never tripped (house idiom).

const STAMP = Date.now().toString().slice(-6);
const TAG = `blog10${STAMP}`;
// BACKLOG-0403 — a tag flagged `feature_layout`: its posts get the fold; TAG's do not.
const FEATURE_TAG = `blog10f${STAMP}`;
const OLDER = `b10-older-${STAMP}`;
const MID = `b10-mid-${STAMP}`;
const NEWER = `b10-newer-${STAMP}`;

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let page: Page;
let api: APIRequestContext;

/** Create a published blog post via the core page API (a post = a core child of /blog).
 *  `published_at`/`tag_slugs` ride PageCreate, but `status` does NOT (it is PageUpdate-only) — a
 *  POST always yields a DRAFT. So publish with a follow-up PUT (mirrors the reliable seeder). */
async function createPost(slug: string, title: string, publishedAt?: string): Promise<void> {
  const res = await api.post("/api/pages", {
    data: {
      slug,
      title,
      html: "",
      js: "",
      scss: "",
      nav_area: "header",
      parent_slug: "blog",
      under_module_pillar: true, // past the ADR-0047 backstop (console-create parity)
      ...(publishedAt ? { published_at: publishedAt } : {}),
      tag_slugs: [TAG],
    },
  });
  expect(res.ok(), `create ${slug} → ${res.status()}`).toBeTruthy();
  // A create is always a draft (status is PageUpdate-only). Publish via PUT so the post is public.
  const pub = await api.put(`/api/pages/blog/${slug}`, {
    data: { title, html: "", js: "", scss: "", status: "published", ...(publishedAt ? { published_at: publishedAt } : {}) },
  });
  expect(pub.ok(), `publish ${slug} → ${pub.status()}`).toBeTruthy();
}

// One square cover per run, uploaded by this spec, so the fold's geometry never depends on which
// image happens to be newest in the library (BACKLOG-0457 AC-2.3). Removed in afterAll.
let coverId: string | undefined;
async function squareCover(): Promise<string> {
  if (coverId) return coverId;
  const name = `b10-cover-${STAMP}.png`;
  const res = await api.post("/api/media", {
    multipart: { file: { name, mimeType: "image/png", buffer: solidPng(1000, 1000, [31, 58, 95]) }, name },
  });
  expect(res.status(), `upload ${name} → ${await res.text()}`).toBe(201);
  coverId = (await res.json()).id as string;
  return coverId;
}

test.beforeAll(async ({ browser, baseURL }) => {
  // Authenticated from the suite's ONE login (auth.setup.ts → ADMIN_STATE). This spec used to
  // sign in itself, which is how a module spec quietly breaks the suite: `login_limiter` allows
  // 5/60s, and once several module specs each spend a login the rest 429. The symptom is not an
  // auth error — it is `page.fill("#email")` timing out, which reads like a UI bug in whatever
  // module happened to run sixth.
  context = await browser.newContext({ storageState: ADMIN_STATE, baseURL });
  page = await context.newPage();
  // The session comes from the suite's ONE login (auth.setup.ts). NOTE the TTL: the stored
  // token expires ~27 min after `setup` runs, so a slow hand-run loop will see every write
  // 401 and it looks like an auth defect in this spec. It is not — re-run `--project=setup`
  // before a hand-run. (Cost an hour of misdiagnosis on 2026-08-04; the giveaway is that a
  // fetch from INSIDE the page 401s too, which no spec-level bug could cause.)
  api = context.request;

  // Publish the /blog pillar (seeded DRAFT by BLOG-01) via a GET-then-PUT round-trip, so the
  // whole cluster is public (obligation 2). Round-trip the returned body so we never guess
  // which fields the update requires. `?preview=1` is required to read a DRAFT (a plain authed
  // GET of a draft 404s — draft-safety).
  const blogRes = await api.get("/api/pages/blog?preview=1");
  expect(blogRes.ok(), `read /blog → ${blogRes.status()}`).toBeTruthy();
  const blog = await blogRes.json();
  const put = await api.put("/api/pages/blog", { data: { ...blog, status: "published" } });
  expect(put.ok(), `publish /blog → ${put.status()}`).toBeTruthy();

  // Ensure the tag exists (posts reference an EXISTING tag; unknown → 422).
  await api.post("/api/tags", { data: { slug: TAG, name: `Blog10 ${STAMP}` } });
  await api.post("/api/tags", {
    data: { slug: FEATURE_TAG, name: `Blog10 Feature ${STAMP}`, feature_layout: true },
  });

  // Three published posts sharing TAG: OLDER < MID < NEWER.
  //
  // THIS SPEC OWNS ITS TIMELINE (BACKLOG-0457 AC-3). Prev/next run over the WHOLE blog, which other
  // specs also write (and some leave posts in). Backdated to February, these three were adjacent
  // only when nothing else on the instance was dated between or after them, so a full run broke
  // "no newer link" on NEWER. Published in order with NO explicit date, the server stamps each at
  // its publish (BLOG-06): they are the three newest posts on the blog, consecutive, and nothing
  // published earlier in the run can sit between or above them (one worker, so nothing runs
  // alongside; afterAll deletes them before the next file).
  await createPost(OLDER, "The Older Post");
  await createPost(MID, "The Middle Post");
  await createPost(NEWER, "The Newer Post");
});

test.afterAll(async () => {
  // Isolation: the assembled gate runs every blog spec against the SAME shared instance, so a spec
  // that leaves its dated posts behind contaminates another spec's GLOBAL newest-first / prev-next
  // assertions. Delete every /blog child this run seeded (all carry the unique STAMP) so the pillar
  // is clean for the next file. Best-effort — a failed delete never fails the run.
  try {
    const list = (await (await api.get("/api/pages")).json()) as Array<{ slug: string; parent_slug: string | null }>;
    for (const p of list) {
      if (p.parent_slug === "blog" && p.slug.includes(STAMP)) await api.delete(`/api/pages/blog/${p.slug}`);
    }
    // TAGS TOO. Deleting only the posts left every run's tags behind: 21 had accumulated on
    // the gate instance before anyone noticed. They are not inert — the blog index renders a
    // tag-filter chip row, so stale tags change what later specs see, and the contamination
    // shows up as a DIFFERENT blog test failing each run rather than as an obvious leak.
    const tags = (await (await api.get("/api/tags")).json()) as Array<{ slug: string }>;
    for (const t of Array.isArray(tags) ? tags : []) {
      if (t.slug?.includes(STAMP)) await api.delete(`/api/tags/${t.slug}`);
    }
    if (coverId) await api.delete(`/api/media/${coverId}`);
  } catch {
    /* best-effort teardown */
  }
  await context.close();
});

test("AC-10.06 — the post SSR HTML carries byline, date, tags, prev/next", async () => {
  let html = "";
  await expect
    .poll(
      async () => {
        const r = await page.request.get(`/blog/${MID}`);
        html = r.ok() ? await r.text() : "";
        return html.includes("tlr-post-meta") ? "ready" : "pending";
      },
      { timeout: 20000 },
    )
    .toBe("ready");

  // AC-10.02 — a visible byline (the site Organization fallback under AUTH-min: no roster name),
  // and a machine-readable + human date, in the SERVER HTML.
  expect(html).toContain("tlr-post-byline");
  const midDay = ((await (await api.get(`/api/pages/blog/${MID}`)).json()).published_at as string).slice(0, 10);
  expect(html).toMatch(new RegExp(`<time class="tlr-post-date" datetime="${midDay}[^"]*">`));

  // AC-10.03 — tags render as links back to the filtered blog index (BACKLOG-0199 AC-5 retargeted
  // them from the /tag/{slug} hubs; BACKLOG-0203 301s a posts-only hub to the same URL).
  expect(html).toContain(`href="/blog?tag=${TAG}"`);

  // AC-10.04 — prev/next are real <a href> to the adjacent PUBLISHED posts, no dead links.
  // MID sits between OLDER and NEWER, so both neighbours are present.
  expect(html).toContain(`rel="prev" href="/blog/${NEWER}"`); // newer = prev (index direction)
  expect(html).toContain(`rel="next" href="/blog/${OLDER}"`); // older = next

  // Related-by-tag was REMOVED (2026-07-28): the post-detail body no longer renders a related
  // section. NEWER/OLDER still appear — but via the prev/next nav (asserted above), not related.
  expect(html).not.toContain("Related posts");
  expect(html).not.toContain(`href="/blog/${MID}"`); // still never links to itself

  // AC-10.01 — the module owns the body: the dedicated <article class="tlr-post"> template,
  // not the bare core page body. BACKLOG-0403: MID carries no feature-layout tag, so it is the
  // plain article — no fold switch, no opened column.
  expect(html).toContain('<article class="tlr-post">');
  expect(html).not.toContain("tlr-post--feature");
});

test("AC-10.04 — the newest post has no dead 'newer' link (end of the timeline)", async () => {
  const r = await page.request.get(`/blog/${NEWER}`);
  const html = r.ok() ? await r.text() : "";
  expect(html).toContain("tlr-post-meta");
  // NEWER is the newest → no 'newer' neighbour; the spacer holds the slot, no dead link.
  expect(html).not.toContain('rel="prev"');
  expect(html).toContain("tlr-post-nav-spacer");
  // It still has an OLDER neighbour (MID).
  expect(html).toContain(`rel="next" href="/blog/${MID}"`);
});

// ── BACKLOG-0179 — the desktop fold (John's pairing session, 2026-09-21) ────────────────────
// A post with a square cover, a lead Section (summary + a Listen CTA) and a TOC: at 1280×800
// the title is left-justified, the 400px cover is the right column, the byline / tags / lead /
// TOC stack on the left, and the first later block starts under the cover; at 390 the order is
// h1 → byline → cover → body, one column. Nothing renders twice.
// BACKLOG-0403 — the fold is the FEATURE template's, so this post carries FEATURE_TAG.
test("AC-0179 — desktop fold: 400px square cover right, summary + listen + TOC left, title left", async () => {
  const slug = `${MID}-fold`;
  // ITS OWN SQUARE COVER (BACKLOG-0457 AC-2.3). It used to take `/api/media?limit=1`, the newest
  // library image, and assert a 400×400 box. Since 2026-09-21 the cover is the WHOLE picture,
  // uncropped (the `.tlr-post-featured-img` rule in blog-post.scss: width/height auto, capped at
  // 400px on both axes; the feature fold's figure is 400px wide), so the box takes the picture's
  // shape. On the gate instance the newest image was the fixtures' 320×80 logo (fixtures.setup.ts,
  // the logo strip), measured 400×80: the figure's 400px width over an 80px-tall picture. The
  // layout was right and the fixture was wrong for this assertion; a square cover makes 400×400.
  const cover = await squareCover();
  const res = await api.post("/api/pages", {
    data: { slug, title: "The Fold Post", html: "", js: "", scss: "", nav_area: "header", parent_slug: "blog", under_module_pillar: true, published_at: "2026-02-10T09:00:00Z", tag_slugs: [TAG, FEATURE_TAG] },
  });
  expect(res.ok(), `create ${slug} → ${res.status()}`).toBeTruthy();
  const pub = await api.put(`/api/pages/blog/${slug}`, {
    data: {
      title: "The Fold Post", html: "", js: "", scss: "", status: "published", published_at: "2026-02-10T09:00:00Z",
      thumbnail_media_id: cover, content_mode: "blocks",
      blocks: [
        { type: "section", keep_narrow: false, content: [
          { type: "p", inlines: [{ type: "text", text: "The summary paragraph of the episode." }] },
          { type: "cta", label: "Listen on Spotify", href: "https://open.spotify.com/episode/x" },
        ] },
        { type: "toc" },
        { type: "section", headline: { type: "h2", inlines: [{ text: "Episode Highlights" }] }, content: [
          { type: "p", inlines: [{ type: "text", text: "The body, below the fold." }] },
          { type: "h3", inlines: [{ text: "A Highlight" }] }, // 0428: an h3 entry, for its indent
          { type: "p", inlines: [{ type: "text", text: "A subsection." }] },
        ] },
      ],
    },
  });
  expect(pub.ok(), `publish ${slug} → ${pub.status()} ${await pub.text()}`).toBeTruthy();

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/blog/${slug}`);
  const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
  const h1 = await box("h1");
  const coverBox = await box(".tlr-post-featured");
  const lead = await box(".tlr-post-body > .tlr-section--lead:first-child");
  const toc = await box(".tlr-post-body > .tlr-toc");
  const later = await box(".tlr-post-body > .tlr-section:nth-of-type(2)");
  expect(await page.locator("h1").evaluate((el) => getComputedStyle(el).textAlign)).toBe("left");
  expect(await page.locator("h1").count()).toBe(1);
  expect(coverBox.width).toBe(400);
  expect(coverBox.height).toBe(400);
  expect(Math.round(coverBox.x + coverBox.width)).toBe(Math.round(h1.x + h1.width)); // right edge of the column
  expect(lead.x).toBeLessThan(coverBox.x);
  expect(lead.x + lead.width).toBeLessThanOrEqual(coverBox.x);
  expect(toc.x).toBe(lead.x);
  // BACKLOG-0428 — the TOC's entries sit left under its left summary, and an h3 keeps its indent.
  expect(await page.locator(".tlr-post-body > .tlr-toc .tlr-toc-list").evaluate((el) => getComputedStyle(el).textAlign)).toBe("left");
  const indent = (sel: string) => page.locator(sel).first().evaluate((el) => parseFloat(getComputedStyle(el).paddingInlineStart));
  expect(await indent(".tlr-post-body > .tlr-toc .tlr-toc-item--h3")).toBeGreaterThan(await indent(".tlr-post-body > .tlr-toc .tlr-toc-item--h2"));
  expect(later.y).toBeGreaterThanOrEqual(coverBox.y + coverBox.height - 1);
  // The WHOLE picture, uncropped (John, 2026-09-21; index.ts featured rendition): no `ar=` crop. The square crop this
  // line asserted first was retired the same day; the spec went stale unrun until BACKLOG-0403 ran it.
  expect(await page.locator(".tlr-post-featured-img").getAttribute("src")).not.toMatch(/ar=/);
  expect(await page.locator(".tlr-hero").count()).toBe(0);
  // BACKLOG-0403 — the feature article, and its lead Section is the listen row.
  expect(await page.locator("article.tlr-post.tlr-post--feature").count()).toBe(1);
  expect(await page.locator(".tlr-post-body > .tlr-section--lead.tlr-listen-row").count()).toBe(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/blog/${slug}`);
  const ys = await page.evaluate(() =>
    ["h1", ".tlr-post-meta", ".tlr-post-featured", ".tlr-post-body", ".tlr-post-tags", ".tlr-post-nav"].map((s) => Math.round(document.querySelector(s)!.getBoundingClientRect().y)),
  );
  // h1 → byline → cover → body → the tag row (the foot, BACKLOG-0199: one row at every width;
  // the drawer this line used to name is gone) → pager.
  for (let i = 1; i < ys.length; i += 1) expect(ys[i - 1]).toBeLessThan(ys[i]);
  const phoneCover = await box(".tlr-post-featured");
  // The cover keeps the PICTURE's shape on the phone (uncropped since 2026-09-21), not a square: its box ratio is the
  // image's own width/height attributes (the reserved box, BACKLOG-0204), within a pixel's rounding.
  const [iw, ih] = await page.locator(".tlr-post-featured-img").evaluate((i) => [Number(i.getAttribute("width")), Number(i.getAttribute("height"))]);
  const phoneImg = await box(".tlr-post-featured-img");
  expect(phoneImg.width).toBeLessThanOrEqual(phoneCover.width + 1); // capped at 400px tall, so a portrait sits narrower
  expect(Math.abs(phoneImg.width / phoneImg.height - iw / ih)).toBeLessThan(0.02);
});

// ── BACKLOG-0403 — a GENERAL post is not folded (John, 2026-10-08) ─────────────────────────
// "basically those two categories get the one template, the rest get core template with no
// overrides". The same shape as the fold post above — a cover, a summary + a Listen CTA, a TOC —
// but tagged only with an UNFLAGGED tag: at 1280 the title centres (core's), the lead Section
// sits at the reading measure centred in the column (not in a grid column beside the cover),
// the cover is in flow above the body, and the lead carries no listen row.
test("BACKLOG-0403 — an unflagged post renders core's template: no fold, no listen row", async () => {
  const slug = `${MID}-plain`;
  const cover = await squareCover();
  const res = await api.post("/api/pages", {
    data: { slug, title: "The Plain Post", html: "", js: "", scss: "", nav_area: "header", parent_slug: "blog", under_module_pillar: true, published_at: "2026-02-11T09:00:00Z", tag_slugs: [TAG] },
  });
  expect(res.ok(), `create ${slug} → ${res.status()}`).toBeTruthy();
  const pub = await api.put(`/api/pages/blog/${slug}`, {
    data: {
      title: "The Plain Post", html: "", js: "", scss: "", status: "published", published_at: "2026-02-11T09:00:00Z",
      ...(cover ? { thumbnail_media_id: cover } : {}), content_mode: "blocks",
      blocks: [
        { type: "section", keep_narrow: false, content: [
          { type: "p", inlines: [{ type: "text", text: "The summary paragraph of the event." }] },
          { type: "cta", label: "Listen on Spotify", href: "https://open.spotify.com/episode/x" },
        ] },
        { type: "toc" },
        { type: "section", headline: { type: "h2", inlines: [{ text: "Event Details" }] }, content: [{ type: "p", inlines: [{ type: "text", text: "The body." }] }] },
      ],
    },
  });
  expect(pub.ok(), `publish ${slug} → ${pub.status()} ${await pub.text()}`).toBeTruthy();

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/blog/${slug}`);
  expect(await page.locator("article.tlr-post").count()).toBe(1);
  expect(await page.locator(".tlr-post--feature").count()).toBe(0);
  expect(await page.locator(".tlr-listen-row").count()).toBe(0);
  expect(await page.locator("h1").evaluate((el) => getComputedStyle(el).textAlign)).toBe("center");
  // BACKLOG-0428 AC-3 — a post without the feature layout keeps core's centred TOC.
  expect(await page.locator(".tlr-post-body > .tlr-toc .tlr-toc-list").evaluate((el) => getComputedStyle(el).textAlign)).toBe("center");
  // The body is a normal flow box, not `display: contents` inside a grid.
  expect(await page.locator(".tlr-post-body").evaluate((el) => getComputedStyle(el).display)).toBe("flow-root");
  // The lead Section centres on the PAGE COLUMN (not on the article, which is measure-wide on a plain
  // post, so equal-room-inside-it held trivially — Cesar's cold read): centre on centre, and never
  // pinned to the column's left edge the way the fold's left column put it.
  const column = (await page.locator("main .tlr-page-column").boundingBox())!;
  const lead = (await page.locator(".tlr-post-body > .tlr-section--lead:first-child").boundingBox())!;
  expect(Math.abs(lead.x + lead.width / 2 - (column.x + column.width / 2))).toBeLessThanOrEqual(2);
  if (cover) {
    // The plain cover's slot is the measure, not the fold's 400px column (finding 3).
    expect(await page.locator(".tlr-post-featured-img").getAttribute("sizes")).toMatch(/, 720px$/);
    // In flow ABOVE the body, never beside it.
    const coverBox = (await page.locator(".tlr-post-featured").boundingBox())!;
    expect(coverBox.y + coverBox.height).toBeLessThanOrEqual(lead.y + 1);
  }
});
