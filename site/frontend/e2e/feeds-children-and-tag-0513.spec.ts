/**
 * BACKLOG-0513 — live feeds for the slider: a pillar's child pages, and the blog by tag.
 *
 * Done-when 3: both render in the existing slider with the existing card, and an author's
 * change reaches the slider without a reseed. Everything the author would do in the Workbench
 * is done here through the API the Workbench calls: a pillar and its child pages, a site feed
 * bound to `Pages → Child pages: <pillar>` (and one to `Blog → Latest posts: Tag <tag>`), and a
 * host page carrying an inline Media (feed) block. Then a child is added (a post is tagged) and
 * the page is loaded again.
 *
 * Fixtures are unique per run (a stamp) and left in place under `nav_area: "private"`, the
 * posture of product-feed.spec.ts, so a rerun never collides with the last one.
 */
import { expect, test, type APIRequestContext } from "@playwright/test";

import { expectOk } from "./expect-response";

const STAMP = Date.now().toString(36);
const HOST = `e2e-0513-host-${STAMP}`;
const TAG = `e2e-0513-tag-${STAMP}`;

test.describe.configure({ mode: "serial" });

async function createPage(
  request: APIRequestContext,
  data: Record<string, unknown>,
  path: string,
  publish: Record<string, unknown> = {},
): Promise<string> {
  const created = await request.post("/api/pages", {
    data: { html: "", js: "", scss: "", nav_area: "private", ...data },
  });
  await expectOk(created, `could not create ${path}`);
  const id = (await created.json()).id as string;
  const pub = await request.put(`/api/pages/${path}`, {
    data: {
      title: data.title,
      html: "",
      js: "",
      scss: "",
      status: "published",
      ...publish,
    },
  });
  await expectOk(pub, `could not publish ${path}`);
  return id;
}

async function bindFeed(
  request: APIRequestContext,
  binding: Record<string, unknown>,
): Promise<void> {
  const current = await request.get("/api/site-settings");
  await expectOk(current, "could not read the site registries");
  const feeds = (
    ((await current.json()).feeds as Record<string, unknown>[]) ?? []
  ).filter((f) => f.name !== binding.name);
  feeds.push(binding);
  await expectOk(
    await request.put("/api/site-settings", { data: { feeds } }),
    "could not save the feed",
  );
}

async function hostPage(
  request: APIRequestContext,
  slug: string,
  feedName: string,
): Promise<void> {
  await createPage(request, { slug, title: `E2E 0513 ${feedName}` }, slug, {
    content_mode: "blocks",
    blocks: [{ type: "media", feed_name: feedName, placement: "inline" }],
  });
}

/** A published header pillar to hang the films off: an existing one, else our own (the cap on
 * pillars is five, so a rerun reuses the first run's rather than minting another). */
async function aPillar(
  request: APIRequestContext,
): Promise<{ slug: string; id: string; title: string }> {
  const list = await request.get("/api/pages");
  await expectOk(list, "could not list pages");
  const pages = (await list.json()) as {
    id: string;
    slug: string;
    title: string;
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
  if (found) return found;
  const slug = "e2e-0513-films";
  const id = await createPage(
    request,
    { slug, title: "E2E Films", nav_area: "header" },
    slug,
  );
  return { slug, id, title: "E2E Films" };
}

const card = (page: import("@playwright/test").Page, title: string) =>
  page.locator(".tlr-slider a.tlr-feed-name", { hasText: title });

test("a pillar's child pages fill the slider, and a new child appears without a reseed", async ({
  page,
  request,
}) => {
  const {
    slug: PILLAR,
    id: pillarId,
    title: pillarTitle,
  } = await aPillar(request);
  const FORGING = `Forging ${STAMP}`;
  const POLISHING = `Polishing ${STAMP}`;
  await createPage(
    request,
    { slug: `forging-${STAMP}`, title: FORGING, parent_slug: PILLAR },
    `${PILLAR}/forging-${STAMP}`,
  );
  const feed = `e2e-0513-films-${STAMP}`;
  await bindFeed(request, {
    name: feed,
    kind: "module",
    module_key: "pages",
    feed_ref: "children",
    scope: `pillar:${pillarId}`,
    count: 12,
  });
  await hostPage(request, HOST, feed);

  // The picker offers the pillar (the Workbench's second selector reads this list).
  const scopes = await request.get(
    "/api/feeds/module-scopes?module_key=pages&feed_ref=children",
  );
  await expectOk(scopes, "could not read the child-pages scopes");
  expect((await scopes.json()) as { value: string }[]).toContainEqual(
    expect.objectContaining({
      value: `pillar:${pillarId}`,
      label: pillarTitle,
    }),
  );

  await page.goto(`/${HOST}`);
  await expect(card(page, FORGING)).toHaveAttribute(
    "href",
    `/${PILLAR}/forging-${STAMP}`,
  );
  await expect(card(page, POLISHING)).toHaveCount(0);

  // The editor adds a film. No seed runs; the next load shows it, after the first.
  await createPage(
    request,
    { slug: `polishing-${STAMP}`, title: POLISHING, parent_slug: PILLAR },
    `${PILLAR}/polishing-${STAMP}`,
  );
  await page.goto(`/${HOST}`);
  await expect(card(page, POLISHING)).toHaveAttribute(
    "href",
    `/${PILLAR}/polishing-${STAMP}`,
  );
  // Page order: the new child sits after the one before it (other children may precede both).
  const names = await page
    .locator(".tlr-slider a.tlr-feed-name")
    .allTextContents();
  expect(names.indexOf(POLISHING)).toBe(names.indexOf(FORGING) + 1);
});

test("the blog feed scoped to a tag fills the slider, and a newly tagged post appears", async ({
  page,
  request,
}) => {
  const probe = await request.get("/api/modules/blog/index");
  expect(
    probe.status(),
    'the gate instance carries the blog (MODULES="blog email ecom")',
  ).not.toBe(404);
  // The blog's draft pillar yields nothing by design (obligation 2), so the fixture publishes it.
  const blog = await request.get("/api/pages/blog?preview=1");
  await expectOk(blog, "could not read the blog pillar");
  const pillar = await blog.json();
  if (pillar.status !== "published") {
    await expectOk(
      await request.put("/api/pages/blog", {
        data: {
          title: pillar.title,
          html: pillar.html,
          js: pillar.js,
          scss: pillar.scss,
          status: "published",
        },
      }),
      "could not publish the blog pillar",
    );
  }
  await expectOk(
    await request.post("/api/tags", {
      data: { slug: TAG, name: `Wedding ${STAMP}` },
    }),
    "could not create the tag",
  );
  const post = (slug: string, title: string, tags: string[]) =>
    createPage(
      request,
      { slug, title, parent_slug: "blog", under_module_pillar: true },
      `blog/${slug}`,
      { tag_slugs: tags },
    );
  await post(`e2e-0513-ring-${STAMP}`, `Ring ${STAMP}`, [TAG]);
  await post(`e2e-0513-other-${STAMP}`, `Other ${STAMP}`, []);

  const feed = `e2e-0513-tag-${STAMP}`;
  await bindFeed(request, {
    name: feed,
    kind: "module",
    module_key: "blog",
    feed_ref: "recent",
    scope: `tag:${TAG}`,
    count: 12,
  });
  const host = `e2e-0513-taghost-${STAMP}`;
  await hostPage(request, host, feed);

  await page.goto(`/${host}`);
  await expect(card(page, `Ring ${STAMP}`)).toBeVisible();
  await expect(card(page, `Other ${STAMP}`)).toHaveCount(0);

  // The editor tags an existing post. The slider follows on the next load.
  await expectOk(
    await request.put(`/api/pages/blog/e2e-0513-other-${STAMP}`, {
      data: {
        title: `Other ${STAMP}`,
        html: "",
        js: "",
        scss: "",
        status: "published",
        tag_slugs: [TAG],
      },
    }),
    "could not tag the second post",
  );
  await page.goto(`/${host}`);
  await expect(card(page, `Other ${STAMP}`)).toBeVisible();
  await expect(card(page, `Ring ${STAMP}`)).toBeVisible();
});
