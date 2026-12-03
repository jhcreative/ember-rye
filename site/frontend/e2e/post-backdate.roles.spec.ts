import { expect, test, type APIRequestContext, type PlaywrightWorkerArgs } from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";
import { roleOfProject } from "./role-state";

// BACKLOG-0454 — a post's Published date is a Workbench field (editor and above), so an old
// episode or a re-run can be backdated. Runs in each role project (as-admin, as-editor,
// as-author) on a `--module blog` instance, vendored beside the core specs.
//
//   editor / admin: set a past date on the post's settings tab → the API stores that day at
//     12:00 UTC (AC-3), the post moves in /blog and its RSS pubDate follows (AC-2); a date after
//     today shows the field's error and is not sent, and the API refuses one with 422 (AC-4).
//   author: no date control anywhere (an author's Workbench is Pages only), and the API refuses
//     an author's date with 403 on the author's OWN post (AC-1, BLOG-06 AC-06.04).
//
// Seeded by an admin through the core API (a post is a core child page under /blog).

const STAMP = Date.now().toString(36).slice(-6);

async function adminApi(playwright: PlaywrightWorkerArgs["playwright"], baseURL: string) {
  return playwright.request.newContext({ baseURL, storageState: ADMIN_STATE, ignoreHTTPSErrors: true });
}

async function seedPost(
  api: APIRequestContext,
  slug: string,
  title: string,
  publishedAt?: string,
  ensureBlog = true, // an author can't publish the pillar; the admin's seed has done it
) {
  const blog = ensureBlog ? await (await api.get("/api/pages/blog?preview=1")).json() : { status: "published" };
  if (blog.status !== "published") {
    const put = await api.put("/api/pages/blog", { data: { ...blog, status: "published" } });
    expect(put.ok(), `publish /blog → ${put.status()}`).toBeTruthy();
  }
  const res = await api.post("/api/pages", {
    data: { slug, title, html: "", js: "", scss: "", nav_area: "header", parent_slug: "blog", under_module_pillar: true },
  });
  expect(res.status(), await res.text()).toBe(201);
  const pub = await api.put(`/api/pages/blog/${slug}`, {
    data: {
      title,
      html: "",
      js: "",
      scss: "",
      status: "published",
      ...(publishedAt ? { published_at: publishedAt } : {}),
    },
  });
  expect(pub.ok(), `publish ${slug} → ${pub.status()} ${await pub.text()}`).toBeTruthy();
}

test("BACKLOG-0454 — the Published date, as the role looking sees it", async ({
  page,
  request,
  playwright,
  baseURL,
}, info) => {
  const role = roleOfProject(info.project.name);
  const slug = `bd-${role}-${STAMP}`;
  const older = `bd-old-${role}-${STAMP}`;
  const admin = await adminApi(playwright, baseURL!);
  await seedPost(admin, older, `Older ${STAMP}`, "2025-06-01T12:00:00Z");
  // The author's own post, so the API refusal below is about the DATE, not ownership (ADR-0027).
  await seedPost(role === "author" ? request : admin, slug, `Re-run ${STAMP}`, undefined, role !== "author");
  await admin.dispose();

  await page.goto(`/workbench/${slug}`);

  if (role === "author") {
    // An author's Workbench is Pages only (BACKLOG-0296 R-3): a post, even their own, is a Blog
    // console row they are never offered, so the editor sends them to Content. No date control
    // reaches an author anywhere; the API is the guard that matters.
    await expect(page).toHaveURL(/\/workbench\/content/);
    await expect(page.locator("#page-published-on")).toHaveCount(0);
    // And the API agrees (BLOG-06 AC-06.04).
    const forged = await request.put(`/api/pages/blog/${slug}`, {
      data: { title: `Re-run ${STAMP}`, html: "", js: "", scss: "", published_at: "2025-05-15T12:00:00Z" },
    });
    expect(forged.status()).toBe(403);
    return;
  }

  const field = page.locator("#page-published-on");
  await expect(field).toBeVisible();

  // AC-4 at the field: tomorrow shows the error and is not sent.
  const tomorrow = new Date(Date.now() + 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const tomorrowDay = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`;
  await field.fill(tomorrowDay);
  await expect(page.getByText("A post can't be dated after today.")).toBeVisible();

  // AC-2 / AC-3: a past day is saved as that day at 12:00 UTC.
  const saved = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${slug}`),
  );
  await field.fill("2025-05-15");
  await field.blur();
  await saved;
  await expect
    .poll(async () => (await (await request.get(`/api/pages/blog/${slug}?preview=1`)).json()).published_at)
    .toMatch(/^2025-05-15T12:00:00/);

  // The index orders by it: the re-run now sits after the 2025-06-01 post.
  const index = await (await request.get("/blog")).text();
  expect(index.indexOf(`/blog/${older}`)).toBeGreaterThan(-1);
  expect(index.indexOf(`/blog/${slug}`)).toBeGreaterThan(index.indexOf(`/blog/${older}`));
  // And the feed's pubDate follows.
  const rss = await (await request.get("/rss/blog")).text();
  const item = rss.slice(rss.indexOf(`/blog/${slug}`));
  expect(item).toMatch(/<pubDate>Thu, 15 May 2025/);

  // AC-4 at the API. Two days out is after today everywhere (tomorrow here can still be today
  // at UTC+14, which the API accepts).
  const twoDays = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const farther = await request.put(`/api/pages/blog/${slug}`, {
    data: { title: `Re-run ${STAMP}`, html: "", js: "", scss: "", published_at: `${twoDays}T12:00:00Z` },
  });
  expect(farther.status()).toBe(422);
  expect((await farther.json()).error.code).toBe("PUBLISHED_AT_IN_FUTURE");
});

// BACKLOG-0457 AC-3 — leave the blog's timeline as found. This spec's posts (every slug carries
// STAMP) go when each test ends, pass or fail, so a later spec's newest-first or prev/next never
// meets them. Best-effort: a failed delete never fails the run.
test.afterEach(async ({ playwright, baseURL }) => {
  const admin = await adminApi(playwright, baseURL!);
  try {
    const list = (await (await admin.get("/api/pages")).json()) as Array<{ slug: string; parent_slug: string | null }>;
    for (const p of list) {
      if (p.parent_slug === "blog" && p.slug.includes(STAMP)) await admin.delete(`/api/pages/blog/${p.slug}`);
    }
  } catch {
    /* best-effort teardown */
  }
  await admin.dispose();
});
