import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
} from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";

// BACKLOG-0501 — renaming the blog pillar keeps the blog.
//
// Red on v1.1.5 (HRH, 2026-11-21): `POST /api/pages/blog/rename {new_slug: portfolio}` answered
// 200 and wrote the 301s, then the index answered `total: 0` and a post rendered as a bare core
// page, because every lookup found the pillar by the literal slug `blog`. Done-when 2: after a
// rename the index, the post template, its BlogPosting, the module feed's links and the old
// addresses (the index, a `?tag=` view, a post) all follow the pillar.
//
// The suite runs at `workers: 1`, so no other spec sees the renamed pillar; afterAll renames it
// back even when an assertion fails, and deletes this spec's posts.
//
// WHAT IT LEAVES (v1.1.6 backend review m-5). afterAll puts `/blog` back to the status it found,
// and deletes the post and the tag. Two redirect rules stay, because the map has no delete API
// and this spec adds none: the rename-back collapses the forward rules (BACKLOG-0508), leaving
// `/portfolio-<stamp> → /blog` and `/portfolio-<stamp>/rn-piece-<stamp> → /blog/rn-piece-<stamp>`.
// Both old paths carry this run's stamp, so no later run or page meets them, and no chain forms.

const STAMP = Date.now().toString().slice(-6);
const TAG = `rn0501${STAMP}`;
const POST = `rn-piece-${STAMP}`;
const NEW_SLUG = `portfolio-${STAMP}`;

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let api: APIRequestContext;
let renamed = false;
let blogStatus: string | null = null;

test.beforeAll(async ({ browser, baseURL }) => {
  context = await browser.newContext({ storageState: ADMIN_STATE, baseURL });
  api = context.request;
  const blog = await (await api.get("/api/pages/blog?preview=1")).json();
  blogStatus = blog.status as string;
  expect(
    (
      await api.put("/api/pages/blog", {
        data: { ...blog, status: "published" },
      })
    ).ok(),
  ).toBeTruthy();
  await api.post("/api/tags", { data: { slug: TAG, name: `Rename ${STAMP}` } });
  const made = await api.post("/api/pages", {
    data: {
      slug: POST,
      title: "A Renamed Piece",
      html: "",
      js: "",
      scss: "",
      nav_area: "header",
      parent_slug: "blog",
      under_module_pillar: true,
      tag_slugs: [TAG],
    },
  });
  expect(made.ok(), `create ${POST} → ${made.status()}`).toBeTruthy();
  const pub = await api.put(`/api/pages/blog/${POST}`, {
    data: {
      title: "A Renamed Piece",
      html: "",
      js: "",
      scss: "",
      status: "published",
    },
  });
  expect(pub.ok(), `publish ${POST} → ${pub.status()}`).toBeTruthy();

  const rn = await api.post("/api/pages/blog/rename", {
    data: { new_slug: NEW_SLUG },
  });
  expect(rn.status(), `rename → ${await rn.text()}`).toBe(200);
  renamed = true;
});

test.afterAll(async () => {
  try {
    if (renamed) {
      const back = await api.post(`/api/pages/${NEW_SLUG}/rename`, {
        data: { new_slug: "blog" },
      });
      expect(back.status(), `rename back → ${await back.text()}`).toBe(200);
    }
    await api.delete(`/api/pages/blog/${POST}`);
    await api.delete(`/api/tags/${TAG}`);
    if (blogStatus && blogStatus !== "published") {
      const blog = await (await api.get("/api/pages/blog?preview=1")).json();
      const put = await api.put("/api/pages/blog", {
        data: { ...blog, status: blogStatus },
      });
      expect(put.ok(), `restore /blog to ${blogStatus}`).toBeTruthy();
    }
  } finally {
    await context.close();
  }
});

test("the index under the new slug lists the post", async () => {
  const index = await api.get("/api/modules/blog/index");
  expect(index.ok()).toBeTruthy();
  const body = await index.json();
  expect(body.total, "the index went empty after the rename").toBeGreaterThan(
    0,
  );

  const r = await api.get(`/${NEW_SLUG}`);
  expect(r.status()).toBe(200);
  expect(await r.text()).toContain(`href="/${NEW_SLUG}/${POST}"`);
});

test("the post keeps its template and its BlogPosting under the new slug", async () => {
  const r = await api.get(`/${NEW_SLUG}/${POST}`);
  expect(r.status()).toBe(200);
  const html = await r.text();
  expect(html).toContain('<article class="tlr-post');
  expect(html).toContain('"@type":"BlogPosting"');
  expect(html).toContain(`/${NEW_SLUG}/${POST}`);
});

test("the old addresses 301 to the new ones, the tag view's query included", async () => {
  for (const [from, to] of [
    ["/blog", `/${NEW_SLUG}`],
    [`/blog?tag=${TAG}`, `/${NEW_SLUG}?tag=${TAG}`],
    [`/blog/${POST}`, `/${NEW_SLUG}/${POST}`],
  ]) {
    const r = await api.get(from, { maxRedirects: 0 });
    expect(r.status(), from).toBe(301);
    const at = new URL(r.headers()["location"], "http://x");
    expect(at.pathname + at.search, from).toBe(to);
  }
});
