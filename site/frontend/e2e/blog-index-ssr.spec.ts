import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";

// BLOG-09 · blog-index SSR (AC-13.01 / AC-09.02 / AC-09.07). Runs on a `--module blog` instance
// in the ASSEMBLED pass (vendored) — the blog module must be installed for `/blog` to mount the
// windowed index surface (BlogIndex) that server-renders the pillar's published posts.
//
// SSR IS THE POINT: every ordering / date / draft-absence assertion reads `request.get(...).text()`
// — the RAW server HTML with NO JavaScript executed (a plain HTTP GET, the JS-off / curl proof
// an answer engine sees). The current page's posts come from PROPS the mount server-fetched from
// `GET /api/modules/blog/index` (published-only, newest-first), so they must be IN that HTML, not
// in an empty div that hydrates (Madi's "Finding-B"). We seed through the CORE REST API (a post is
// a core child page, so create/publish/tag ride /api/pages + /api/tags), never fragile selectors.
//
// FINDING-#1 REGRESSION GUARD (the one this spec exists to hold): each card's DATE is the
// backdated `published_at`, NOT `created_at`. Every seeded post is CREATED today but PUBLISHED
// with a backdated `published_at`, so a card that shows today's date would prove the render fell
// back to created_at — the BLOG-06 regression. We assert the backdated instants are present and
// today's create date is absent.
//
// One shared serial session so the per-test login limiter (5/60s) is never tripped (house idiom).
//
// THIS SPEC OWNS ITS TIMELINE (BACKLOG-0457 AC-3). The whole-blog `/blog` is shared: other specs
// (core caption-centred, listen-links, post-cover-credit, post-single-image-once; module
// blog-admin-console, post-detail-ssr, post-backdate.roles) publish posts there, and some leave them
// behind, so "newest first" and "Page 1 of 2" over `/blog` measured whoever ran before. Every
// timeline assertion reads THIS spec's own tag view, `/blog?tag=<TAG>`, which the server filters
// (BACKLOG-0199/0207) and pages (the pager keeps the filter): a timeline nothing else can join. The
// empty-copy test, which is about the whole blog, takes the whole blog for its one assertion and
// gives every other post back.

const STAMP = Date.now().toString().slice(-6);
const TAG = `idx${STAMP}`;
// A real tag with NO posts. Since BACKLOG-0207 (2026-09-23) a view of a tag no published post
// carries is an honest 404 (blogIndexView), so this drives that 404, not a no-match copy.
const EMPTY_TAG = `idxempty${STAMP}`;
const DRAFT = `idx-draft-${STAMP}`;

// 21 published posts → two windows (BLOG_INDEX_PAGE_SIZE = 20, BACKLOG-0448), so the pager appears
// and page 2 holds the oldest post. Index i (1..21) publishes on 2026-01-ii → i=21 is NEWEST.
const PUBLISHED_COUNT = 21;
const postSlug = (i: number) => `idx-${STAMP}-${String(i).padStart(2, "0")}`;
const postTitle = (i: number) => `Index Post ${String(i).padStart(2, "0")}`;
const publishedAt = (i: number) => `2026-01-${String(i).padStart(2, "0")}T09:00:00Z`;

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let page: Page;
let api: APIRequestContext;

/** Create ONE published, tagged blog post via the core page API (a post = a core child of /blog).
 *  `published_at`/`tag_slugs` ride PageCreate, but `status` does NOT (it is PageUpdate-only) — a
 *  POST always yields a DRAFT. So publish with a follow-up PUT (mirrors the reliable seeder). */
async function createPost(slug: string, title: string, when: string): Promise<void> {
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
      published_at: when,
      tag_slugs: [TAG],
    },
  });
  expect(res.ok(), `create ${slug} → ${res.status()}`).toBeTruthy();
  // A create is always a draft (status is PageUpdate-only). Publish via PUT so the post is public.
  const pub = await api.put(`/api/pages/blog/${slug}`, {
    data: { title, html: "", js: "", scss: "", status: "published", published_at: when },
  });
  expect(pub.ok(), `publish ${slug} → ${pub.status()}`).toBeTruthy();
}

/** Flip one /blog post's status, leaving everything else as stored. Only the status and the
 *  required buffers ride the PUT: a Blocks-mode post's `html` is its render cache and must go back
 *  empty (a non-empty one is refused as source), a Code-mode post's is its content and goes back
 *  as read. `blocks` is omitted, so it is left alone. */
async function setStatus(slug: string, status: "draft" | "published") {
  const body = await (await api.get(`/api/pages/blog/${slug}?preview=1`)).json();
  return api.put(`/api/pages/blog/${slug}`, {
    data: {
      title: body.title,
      html: body.content_mode === "code" ? body.html : "",
      js: body.js ?? "",
      scss: body.scss ?? "",
      status,
    },
  });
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

  // Publish the /blog pillar (seeded DRAFT by BLOG-01) via a GET-then-PUT round-trip so the whole
  // cluster is public (Orly obligation 2). Round-trip the body so we never guess required fields.
  // `?preview=1` is required to read a DRAFT page — a plain authed GET of a draft 404s (draft-safety).
  const blogRes = await api.get("/api/pages/blog?preview=1");
  expect(blogRes.ok(), `read /blog → ${blogRes.status()}`).toBeTruthy();
  const blog = await blogRes.json();
  const put = await api.put("/api/pages/blog", { data: { ...blog, status: "published" } });
  expect(put.ok(), `publish /blog → ${put.status()}`).toBeTruthy();

  // Tags must pre-exist (an unknown tag_slug → 422). One tag on every post; one empty tag.
  await api.post("/api/tags", { data: { slug: TAG, name: `Index ${STAMP}` } });
  await api.post("/api/tags", { data: { slug: EMPTY_TAG, name: `Empty ${STAMP}` } });

  // 21 published posts, oldest→newest by published_at.
  for (let i = 1; i <= PUBLISHED_COUNT; i++) {
    await createPost(postSlug(i), postTitle(i), publishedAt(i));
  }

  // One DRAFT post (never published) — must be absent from every public SSR view.
  const draft = await api.post("/api/pages", {
    data: {
      slug: DRAFT,
      title: "Index Draft Post",
      html: "",
      js: "",
      scss: "",
      nav_area: "header",
      parent_slug: "blog",
      under_module_pillar: true,
      tag_slugs: [TAG],
      // no status → created as draft (the create route always stamps 'draft')
    },
  });
  expect(draft.ok(), `create draft → ${draft.status()}`).toBeTruthy();
});

/** Other specs' posts the empty-copy test drafted, recorded as each is drafted (BACKLOG-0457). */
const borrowedPosts: string[] = [];

/** Publish every borrowed post again, and fail loudly, naming each, if one does not come back. */
async function giveBack(): Promise<void> {
  const failed: string[] = [];
  for (const slug of borrowedPosts.splice(0)) {
    try {
      const res = await setStatus(slug, "published");
      if (!res.ok()) failed.push(`${slug} → ${res.status()}`);
    } catch (err) {
      failed.push(`${slug} → ${(err as Error).message}`);
    }
  }
  expect(failed, `borrowed posts NOT given back, still draft: ${failed.join(", ")}`).toStrictEqual([]);
}

test.afterAll(async () => {
  // FIRST, and outside the best-effort block below: the borrowed posts go back before anything
  // else, and a failure here fails the run rather than leaving another spec's blog empty.
  await giveBack();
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
  } catch {
    /* best-effort teardown */
  }
  await context.close();
});

test("AC-09.02 — /blog SSR (JS-off) lists the window's published posts, newest-first", async () => {
  let html = "";
  await expect
    .poll(
      async () => {
        const r = await page.request.get(`/blog?tag=${TAG}`);
        html = r.ok() ? await r.text() : "";
        return html.includes(postTitle(PUBLISHED_COUNT)) ? "ready" : "pending";
      },
      { timeout: 20000 },
    )
    .toBe("ready");

  // Page 1 = the newest 20 (posts 21..2). NEWEST-FIRST: the newest title precedes the next-newest
  // in the raw HTML, and post 11 precedes post 2. Position, not just presence, proves the order.
  expect(html.indexOf(postTitle(PUBLISHED_COUNT))).toBeLessThan(html.indexOf(postTitle(11)));
  expect(html.indexOf(postTitle(11))).toBeGreaterThan(-1);
  expect(html.indexOf(postTitle(11))).toBeLessThan(html.indexOf(postTitle(10)));
  expect(html.indexOf(postTitle(10))).toBeLessThan(html.indexOf(postTitle(2)));

  // The 21st (oldest) post is on PAGE 2 — absent from page 1 (20 a page, BACKLOG-0448).
  expect(html).not.toContain(postTitle(1));

  // Each title is a real link to its post detail (/blog/{slug}), server-rendered.
  expect(html).toContain(`href="/blog/${postSlug(11)}"`);
});

test("AC-09.07 (finding-#1 guard) — each card's date is the backdated published_at, not created_at", async () => {
  const r = await page.request.get(`/blog?tag=${TAG}`);
  const html = await r.text();

  // The <time datetime> is the BACKDATED published_at (2026-01-xx), the single BLOG-06 source the
  // card renders from. The newest post's backdated instant must be present… (case-insensitive:
  // the React card serializes the attribute as `dateTime`; HTML attribute names are case-insensitive.)
  expect(html).toMatch(new RegExp(`<time[^>]*datetime="2026-01-${"11"}[^"]*"`, "i"));
  expect(html).toMatch(/datetime="2026-01-/i); // the whole window dates from January

  // …and TODAY'S create date must be ABSENT: every post was created during this test run, so a
  // datetime pointing at the run date would prove the render fell back to created_at (the exact
  // BLOG-06 regression this guards). Compare against the real create date read back from the API.
  const created = await api.get(`/api/pages/blog/${postSlug(11)}`);
  const createdIso = (await created.json()).created_at as string;
  const createdDay = createdIso.slice(0, 10); // YYYY-MM-DD of the create instant
  expect(createdDay.startsWith("2026-01-")).toBeFalsy(); // sanity: create date is NOT in the seeded range
  // Case-insensitive: the card serializes React's `dateTime`; HTML attribute names are case-insensitive.
  expect(html).not.toMatch(new RegExp(`datetime="${createdDay}`, "i"));
});

test("AC-09.02 — a DRAFT post is absent from every public SSR window", async () => {
  const p1 = await (await page.request.get(`/blog?tag=${TAG}`)).text();
  const p2 = await (await page.request.get(`/blog?tag=${TAG}&page=2`)).text();
  // The draft never appears — not on page 1, not on page 2, not by title, not by slug.
  expect(p1).not.toContain("Index Draft Post");
  expect(p2).not.toContain("Index Draft Post");
  expect(p1).not.toContain(`/blog/${DRAFT}`);
  expect(p2).not.toContain(`/blog/${DRAFT}`);
});

test("AC-13.01 — the pager is real <a href> the SSR HTML carries, and page 2 SSRs the oldest post", async () => {
  // React SSR interleaves `<!-- -->` markers between static text and interpolated values, so the
  // counter renders as `Page <!-- -->1<!-- --> of <!-- -->2` in the raw HTML — strip the comment
  // markers before matching "Page N of 2" (the visible text). The pager href is root-relative WITH
  // the path (`/blog?page=2`), the canonical form the router emits — not a bare `?page=2`.
  const stripComments = (s: string) => s.replace(/<!--[\s\S]*?-->/g, "");

  // Page 1: an "Older posts" pager link to page 2, and the honest page counter — server-rendered.
  const p1 = stripComments(await (await page.request.get(`/blog?tag=${TAG}`)).text());
  expect(p1).toContain(`href="/blog?tag=${TAG}&amp;page=2"`); // real anchor, not a JS-only control
  expect(p1).toMatch(/Page\s+1\s+of\s+2/);

  // Page 2: SSRs the oldest post (post 1), and a "Newer posts" link BACK to /blog.
  const p2 = stripComments(await (await page.request.get(`/blog?tag=${TAG}&page=2`)).text());
  expect(p2).toContain(postTitle(1));
  expect(p2).toContain(`href="/blog?tag=${TAG}"`); // newer → page 1, the filter kept
  expect(p2).toMatch(/Page\s+2\s+of\s+2/);
});

test("BACKLOG-0448 AC-5 — an old page past the last lands on the last page: real posts, its own canonical", async () => {
  // RSB's /blog?page=5..8 were live links at 10 a page; at 20 they are past the end. The backend
  // clamps to the last page (windowed_published_posts), so the reader gets real posts, never an
  // empty list or a 500, and the canonical names the page actually served.
  const res = await page.request.get(`/blog?tag=${TAG}&page=8`);
  expect(res.status()).toBe(200);
  const html = res.ok() ? (await res.text()).replace(/<!--[\s\S]*?-->/g, "") : "";
  expect(html).toContain(postTitle(1)); // the oldest post, page 2's only one
  expect(html).toMatch(/Page\s+2\s+of\s+2/);
  expect(html).toMatch(new RegExp(`<link rel="canonical" href="[^"]*/blog\\?tag=${TAG}&amp;page=2"`));
  expect(html).not.toContain("No posts have been published yet.");
});

test("BACKLOG-0448 AC-6 — a full twenty-post page's served HTML stays under the PQ-1 ceiling", async () => {
  const html = await (await page.request.get(`/blog?tag=${TAG}`)).text();
  const tokens = Math.ceil(html.length / 4);
  console.log(`blog page 1 (20 posts) served HTML: ~${tokens} tokens (ceiling 25000)`);
  expect(tokens).toBeLessThan(25_000);
});

test("BACKLOG-0207 — a view of a tag no published post carries is an honest 404", async () => {
  // Was "no-match copy is DISTINCT from the empty copy" and asserted "No posts match that tag." on
  // this URL. Stale since 0207 (c5f46068, 2026-09-23): such a view is now a 404, never a soft 200
  // under a no-match line (blog-index.test.ts pins blogIndexView's rule). Measured on the v1.1.3
  // gate instance (2026-10-22): the copy was not found because the page was the 404.
  const res = await page.request.get(`/blog?tag=${EMPTY_TAG}`);
  expect(res.status()).toBe(404);
  const html = await res.text();
  expect(html).not.toContain("No posts have been published yet.");
  expect(html).not.toContain(postTitle(PUBLISHED_COUNT));
});

test("AC-09.02 — the empty (zero-posts) copy renders in SSR when the window is empty", async () => {
  // Runs LAST (serial): unpublish every post so the published window is empty, then GET /blog with
  // NO JS — the SSR body must carry the EMPTY copy (not the no-match copy).
  //
  // BACKLOG-0457 AC-3 — the empty copy is about the WHOLE blog, so this test takes it: this spec's
  // own posts go to draft (afterAll deletes them) and every OTHER published post is BORROWED, set to
  // draft for the one assertion and published again (a republish keeps its date, BLOG-06 AC-06.02).
  //
  // The give-back is not this test's job (cold review, 2026-10-23): a `finally` here is skipped when
  // the test times out, and that would leave the blog empty for every later spec. Each post is
  // recorded in `borrowedPosts` the moment it is drafted, and `giveBack()` in afterAll publishes each
  // one again and fails loudly if any does not come back.
  const all = (await (await api.get("/api/pages")).json()) as Array<{
    slug: string;
    parent_slug: string | null;
    status: string;
  }>;
  const others = all.filter(
    (p) => p.parent_slug === "blog" && p.status === "published" && !p.slug.includes(STAMP),
  );
  // Every PUT is a round trip; the poll is up to 20 s. Give the test room for all of them.
  test.setTimeout(30_000 + (PUBLISHED_COUNT + others.length) * 2_000);
  for (let i = 1; i <= PUBLISHED_COUNT; i++) {
    const res = await setStatus(postSlug(i), "draft");
    expect(res.ok(), `unpublish ${postSlug(i)} → ${res.status()}`).toBeTruthy();
  }
  for (const p of others) {
    borrowedPosts.push(p.slug); // recorded first: a PUT that fails part-way is still given back
    const res = await setStatus(p.slug, "draft");
    expect(res.ok(), `borrow ${p.slug} → ${res.status()}`).toBeTruthy();
  }
  let html = "";
  await expect
    .poll(
      async () => {
        html = await (await page.request.get("/blog")).text();
        return html.includes("No posts have been published yet.") ? "ready" : "pending";
      },
      { timeout: 20000 },
    )
    .toBe("ready");
  expect(html).not.toContain("No posts match that tag."); // the empty copy, not the no-match copy
});
