import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";

// BLOG-09 · Posts console (AC-13.03, ADR-0047 MOD-ADMIN-01). Runs on a `--module blog` instance in
// the ASSEMBLED pass (vendored) — the blog module must be installed for the /blog pillar editor to
// mount the `Editor` (BlogAdmin) surface at `/workbench/blog/module` (the "Posts" tab).
//
// What this pins:
//   • the console lists the pillar's posts WITH their tags in ONE load — the BLOG-09 N+1 fix
//     (`GET /api/modules/blog/admin/posts` batches tags server-side, replacing list-then-detail-
//     per-post). Proven at the NETWORK layer: one admin-posts request, zero per-post child reads.
//   • `+Post` create-and-navigates into the new item's editor (AC-MA1.08).
//
// AUTH via Playwright STORAGESTATE (the e2e login idiom, MEMORY reference_e2e_login_and_browser_
// automation): the per-test login limiter is 5/60s, so we log in exactly ONCE, capture the signed
// session cookie as storageState, and open the working context already authenticated — no repeated
// UI logins to trip the limiter. Seeding rides the core REST API on that same authenticated
// context (a post is a core child page: /api/pages + /api/tags).

const STAMP = Date.now().toString().slice(-6);
const TAG = `con${STAMP}`;
const TAG_NAME = `Console ${STAMP}`;
const POSTS = [
  { slug: `con-${STAMP}-a`, title: `Console Post A ${STAMP}` },
  { slug: `con-${STAMP}-b`, title: `Console Post B ${STAMP}` },
];

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let page: Page;
let api: APIRequestContext;

async function createPost(slug: string, title: string): Promise<void> {
  const res = await api.post("/api/pages", {
    data: {
      slug,
      title,
      html: "",
      js: "",
      scss: "",
      nav_area: "header",
      parent_slug: "blog",
      under_module_pillar: true,
      published_at: "2026-03-01T09:00:00Z",
      tag_slugs: [TAG],
    },
  });
  expect(res.ok(), `create ${slug} → ${res.status()}`).toBeTruthy();
  // A create is always a draft (`status` is PageUpdate-only, not PageCreate). Publish via PUT.
  const pub = await api.put(`/api/pages/blog/${slug}`, {
    data: { title, html: "", js: "", scss: "", status: "published", published_at: "2026-03-01T09:00:00Z" },
  });
  expect(pub.ok(), `publish ${slug} → ${pub.status()}`).toBeTruthy();
}

test.beforeAll(async ({ browser, baseURL }) => {
  // Authenticated from the suite's ONE login (auth.setup.ts → ADMIN_STATE). This spec had the
  // right instinct — harvest a storageState instead of logging in per test — but it still spent
  // a login to build it. `login_limiter` allows 5/60s across the whole run, so every module spec
  // that mints its own state pushes the suite closer to a 429 that surfaces as
  // `page.fill("#email")` timing out, in whichever spec happens to run sixth.
  context = await browser.newContext({ storageState: ADMIN_STATE, baseURL });
  page = await context.newPage();
  // The session comes from the suite's ONE login (auth.setup.ts). NOTE the TTL: the stored
  // token expires ~27 min after `setup` runs, so a slow hand-run loop will see every write
  // 401 and it looks like an auth defect in this spec. It is not — re-run `--project=setup`
  // before a hand-run. (Cost an hour of misdiagnosis on 2026-08-04; the giveaway is that a
  // fetch from INSIDE the page 401s too, which no spec-level bug could cause.)
  api = context.request;

  // Publish the /blog pillar so its editor + console are reachable (round-trip the body).
  // `?preview=1` is required to read a DRAFT page — a plain authed GET of a draft 404s (draft-safety).
  const blogRes = await api.get("/api/pages/blog?preview=1");
  expect(blogRes.ok(), `read /blog → ${blogRes.status()}`).toBeTruthy();
  const blog = await blogRes.json();
  const put = await api.put("/api/pages/blog", { data: { ...blog, status: "published" } });
  expect(put.ok(), `publish /blog → ${put.status()}`).toBeTruthy();

  // A tag every seeded post carries — so the console must show a NON-EMPTY tags column.
  await api.post("/api/tags", { data: { slug: TAG, name: TAG_NAME } });
  for (const p of POSTS) await createPost(p.slug, p.title);
});

test.afterAll(async () => {
  // Isolation: the assembled gate runs every blog spec against the SAME shared instance, so a spec
  // that leaves its dated posts behind contaminates another spec's GLOBAL newest-first / prev-next
  // assertions. Delete every /blog child this run seeded (all carry the unique STAMP) so the pillar
  // is clean for the next file. Best-effort — a failed delete never fails the run.
  try {
    const list = (await (await api.get("/api/pages")).json()) as Array<{ slug: string; parent_slug: string | null }>;
    for (const p of list) {
      // This run's STAMP'd posts, plus the +Post flow's server-slugged `untitled-post-*` draft
      // (its slug carries no STAMP, so match the prefix — only this spec mints them under /blog).
      if (p.parent_slug === "blog" && (p.slug.includes(STAMP) || p.slug.startsWith("untitled-post-"))) {
        await api.delete(`/api/pages/blog/${p.slug}`);
      }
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

test("AC-13.03 — the Posts console lists the pillar's posts WITH tags in one load (no N+1)", async () => {
  // Record every API request the console load fires, so the N+1 claim is checked at the wire.
  const apiCalls: string[] = [];
  page.on("request", (req) => {
    const u = new URL(req.url());
    if (u.pathname.startsWith("/api/")) apiCalls.push(u.pathname);
  });

  await page.goto("/workbench/blog/module");

  // Both posts appear, each with its TAG — i.e. tags arrived batched with the list, not fetched
  // per row. The title renders in the list; the tag renders as a Badge carrying the tag NAME.
  //
  // Scoped to the visible TITLE cell (BACKLOG-0457 AC-2.1). Since 0212 / 0283a (bf31df89) each row
  // also carries the title as visually-hidden text in the cover cell, the row-activate button's
  // accessible name (BlogAdmin.tsx `srName`), so a bare getByText matched two nodes and failed
  // strict mode. The product is right (the button needs the name); the locator was stale.
  const titleCell = (title: string) => page.locator(".tlr-page-title", { hasText: title });
  await expect(titleCell(POSTS[0].title)).toBeVisible();
  await expect(titleCell(POSTS[1].title)).toBeVisible();
  await expect(page.getByText(TAG_NAME).first()).toBeVisible();

  // The BLOG-09 batching, asserted structurally:
  //   • the batched list endpoint was hit (the ONE source of the rows + their tags);
  const adminPostsCalls = apiCalls.filter((p) => p === "/api/modules/blog/admin/posts");
  expect(adminPostsCalls.length, "the batched /admin/posts endpoint should back the list").toBeGreaterThanOrEqual(1);
  //   • and NO per-post child read fired — the exact shape of the old N+1 (one /api/pages/blog/<slug>
  //     GET per row to fetch that post's tags). The pillar read `/api/pages/blog` (no trailing slug)
  //     is the editor shell's own load and is deliberately NOT matched.
  const perPostReads = apiCalls.filter((p) => /^\/api\/pages\/blog\/[^/]+$/.test(p));
  expect(perPostReads, `no per-post N+1 reads expected, saw: ${perPostReads.join(", ")}`).toHaveLength(0);
});

test("AC-MA1.08 — +Post creates a post and navigates into its editor", async () => {
  await page.goto("/workbench/blog/module");
  await expect(page.locator(".tlr-page-title", { hasText: POSTS[0].title })).toBeVisible(); // console ready (title cell, 0457 AC-2.1)

  // +Post: the toolbar action creates the child page under the pillar and routes straight into the
  // new item's editor. createPost mints an `untitled-post-<suffix>` slug (blog is no-table — the
  // page IS the post), so the destination is /workbench/untitled-post-<suffix>.
  await page.getByRole("button", { name: "+Post" }).click();
  await expect(page).toHaveURL(/\/workbench\/untitled-post-[a-z0-9-]+/);
});
