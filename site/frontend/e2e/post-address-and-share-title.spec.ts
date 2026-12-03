/**
 * BACKLOG-0253 + BACKLOG-0226 (v0.9.96) — a new post's address follows its title; a page has
 * its own share title. Signs in through the suite's saved login (verify-without-John rule).
 *
 *   0253 — `+Post` creates the row as `untitled-post-<suffix>` before a title exists. In the
 *          real editor: type a title → the Address block says where it will publish → press
 *          Publish → the editor follows to the title's slug, the post is public there, and the
 *          placeholder address is not. The rule keys on the placeholder's shape (core), so the
 *          row is seeded through the API rather than through the blog module's +Post button,
 *          which keeps this spec in every Tier 3 run whatever modules are installed.
 *   0226 — a set share title is what the served page's og:title and twitter:title say, while
 *          the <title> and the page title stay as they were.
 *
 * Hermetic: every slug carries this run's stamp.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";

const STAMP = Date.now().toString(36).slice(-6);
const PLACEHOLDER = `untitled-post-e2e${STAMP}`;
const TITLE = `Private event ${STAMP}`;
const DERIVED = `private-event-${STAMP}`;
const SHARE_PAGE = `e2e-share-${STAMP}`;
const SHARE = `A longer title for the share card ${STAMP}`;

test.describe.configure({ mode: "serial" });

/** A pillar to hang the post off: an existing published header pillar, else our own. */
async function aPillar(request: APIRequestContext): Promise<string> {
  const list = await request.get("/api/pages");
  expect(list.ok()).toBeTruthy();
  const pages = (await list.json()) as {
    slug: string;
    parent_slug: string | null;
    nav_area: string;
    is_home: boolean;
    status: string;
    module_key?: string | null;
  }[];
  const found = pages.find(
    (p) =>
      p.parent_slug === null &&
      p.nav_area === "header" &&
      !p.is_home &&
      p.status === "published" &&
      !p.module_key,
  );
  if (found) return found.slug;
  const slug = `e2e-pillar-${STAMP}`;
  const created = await request.post("/api/pages", {
    data: { slug, title: "E2E Pillar", html: "<p>x</p>", js: "", scss: "", nav_area: "header", content_mode: "code" },
  });
  expect(created.status(), await created.text()).toBe(201);
  const pub = await request.put(`/api/pages/${slug}`, {
    data: { title: "E2E Pillar", html: "<p>x</p>", js: "", scss: "", content_mode: "code", status: "published" },
  });
  expect(pub.ok(), await pub.text()).toBeTruthy();
  return slug;
}

test("0253 — a new post publishes at its title's address, and the editor follows", async ({
  page,
  request,
  playwright,
}) => {
  const pillar = await aPillar(request);
  const created = await request.post("/api/pages", {
    data: {
      slug: PLACEHOLDER,
      title: "Untitled post",
      html: "<p>A short post.</p>",
      js: "",
      scss: "",
      parent_slug: pillar,
      content_mode: "code",
    },
  });
  expect(created.status(), await created.text()).toBe(201);

  await page.goto(`/workbench/${PLACEHOLDER}`);
  const title = page.getByRole("textbox", { name: /Title$/ });
  await expect(title).toBeVisible();
  await title.fill(TITLE);
  await title.blur();

  // The Address block names where it will publish while that is still true.
  await expect(page.getByText(`Publishes at /${pillar}/${DERIVED}`)).toBeVisible();

  await page.getByRole("radio", { name: /^Publish/ }).click();
  await expect(page).toHaveURL(new RegExp(`/workbench/${DERIVED}$`), { timeout: 15_000 });

  // Public at the title's address; the placeholder was never public and is not now.
  const anon = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    expect((await anon.get(`/api/pages/${pillar}/${DERIVED}`)).status()).toBe(200);
    expect((await anon.get(`/api/pages/${pillar}/${PLACEHOLDER}`)).status()).toBe(404);
  } finally {
    await anon.dispose();
  }
  // The hint is gone once the slug is the author's (derived) one.
  await expect(page.getByText(/Publishes at/)).toHaveCount(0);
});

test("0226 — the share title is what the page's og:title and twitter:title say", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/pages", {
    data: { slug: SHARE_PAGE, title: "About", html: "<p>x</p>", js: "", scss: "", nav_area: "footer", content_mode: "code" },
  });
  expect(created.status(), await created.text()).toBe(201);
  const put = await request.put(`/api/pages/${SHARE_PAGE}`, {
    data: {
      title: "About",
      html: "<p>x</p>",
      js: "",
      scss: "",
      content_mode: "code",
      status: "published",
      og_title: SHARE,
    },
  });
  expect(put.ok(), await put.text()).toBeTruthy();

  await page.goto(`/${SHARE_PAGE}`);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", SHARE);
  await expect(page.locator('meta[name="twitter:title"]')).toHaveAttribute("content", SHARE);
  await expect(page).toHaveTitle(/About/);
  await expect(page).not.toHaveTitle(new RegExp(SHARE));
});
