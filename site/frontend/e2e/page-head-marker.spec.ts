import { expect, test, type APIRequestContext } from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";

// v1.1.6 cold review m-3: the page-head marker (`<!--tlr:page-head-->`, BACKLOG-0505) is the
// module's, never the author's. A Code block emits the author's HTML raw, so a text-led post whose
// snippet carried the marker took `headInBody` and drew its eyebrow, h1 and subtitle inside the
// snippet, mid-article. Core now strips the marker from the authored body before the module sees
// it: the title stays at the top of the column, once.

const STAMP = Date.now().toString().slice(-6);
const SLUG = `phm-${STAMP}`;
const TITLE = "A Post With A Pasted Marker";

test.describe.configure({ mode: "serial" });

let api: APIRequestContext;
let blogStatus: string | null = null;

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await playwright.request.newContext({
    storageState: ADMIN_STATE,
    baseURL,
  });
  const blog = await (await api.get("/api/pages/blog?preview=1")).json();
  blogStatus = blog.status as string;
  if (blogStatus !== "published")
    expect(
      (
        await api.put("/api/pages/blog", {
          data: { ...blog, status: "published" },
        })
      ).ok(),
    ).toBeTruthy();
  const created = await api.post("/api/pages", {
    data: {
      slug: SLUG,
      title: TITLE,
      html: "",
      js: "",
      scss: "",
      nav_area: "header",
      parent_slug: "blog",
      under_module_pillar: true,
    },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const put = await api.put(`/api/pages/blog/${SLUG}`, {
    data: {
      title: TITLE,
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      blocks: [
        {
          type: "section",
          content: [
            {
              type: "p",
              inlines: [{ type: "text", text: "The opening words." }],
            },
          ],
        },
        {
          type: "code",
          html: '<div class="e2e-snippet"><!--tlr:page-head--><p>A pasted snippet.</p></div>',
          js: "",
          scss: "",
        },
      ],
    },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
});

test.afterAll(async () => {
  try {
    await api.delete(`/api/pages/blog/${SLUG}`);
    if (blogStatus && blogStatus !== "published") {
      const blog = await (await api.get("/api/pages/blog?preview=1")).json();
      await api.put("/api/pages/blog", {
        data: { ...blog, status: blogStatus },
      });
    }
  } finally {
    await api.dispose();
  }
});

test("m-3: a marker in an author's Code block does not move the title into it", async ({
  page,
}) => {
  await page.goto(`/blog/${SLUG}`);
  await expect(page.locator(".e2e-snippet")).toHaveCount(1);
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator("h1")).toHaveText(TITLE);
  await expect(
    page.locator(".e2e-snippet h1, .e2e-snippet .tlr-page-head"),
  ).toHaveCount(0);
  // The title sits above the post's body, not in the middle of it.
  const h1 = (await page.locator("h1").boundingBox())!;
  const snippet = (await page.locator(".e2e-snippet").boundingBox())!;
  expect(h1.y).toBeLessThan(snippet.y);
});
