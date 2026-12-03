/**
 * BACKLOG-0424 — Code blocks on one page each run in their own scope, and `:root` in a block's
 * SCSS reaches the block's region instead of matching nothing.
 *
 * One page, written by API: two Code blocks that BOTH declare `const mark` (before 0424 the
 * joined script was a SyntaxError and neither ran), a third between them that throws (it must
 * log and let the next run), and a `:root` custom property the first block's paragraph reads.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";

const SLUG = "e2e-code-block-scope";

async function putPage(request: APIRequestContext) {
  const existing = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: "E2E Code Block Scope", html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const blocks = [
    {
      type: "section",
      headline: { type: "h2", inlines: [{ text: "Scoped" }] },
      content: [{ type: "p", inlines: [{ text: "Three Code blocks follow." }] }],
    },
    {
      type: "code",
      html: '<p class="e2e-first">First</p>',
      js: "const mark = 'first'; root.querySelector('.e2e-first').dataset.ran = mark;",
      scss: ":root { --e2e-ink: rgb(1, 2, 3); }\n.e2e-first { color: var(--e2e-ink); }",
    },
    { type: "code", html: "", js: "throw new Error('e2e-0424 boom');", scss: "" },
    {
      type: "code",
      html: '<p class="e2e-second">Second</p>',
      js: "const mark = 'second'; root.querySelector('.e2e-second').dataset.ran = mark;",
      scss: "",
    },
  ];
  const put = await request.put(`/api/pages/${SLUG}`, {
    data: {
      title: "E2E Code Block Scope",
      html: "",
      js: "",
      scss: "",
      content_mode: "blocks",
      blocks,
      status: "published",
    },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

test.describe("BACKLOG-0424 — Code block scope", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request);
  });

  test("two blocks declaring the same const both run; one that throws stops neither", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await page.goto(`/${SLUG}`);
    await expect(page.locator(".e2e-first")).toHaveAttribute("data-ran", "first");
    await expect(page.locator(".e2e-second")).toHaveAttribute("data-ran", "second");
    // The thrower is block 3 in the stack, and says so.
    expect(errors.some((e) => e.includes("[tailor] code block 3:"))).toBe(true);
  });

  test("a :root custom property in a block's SCSS applies inside the page", async ({ page }) => {
    await page.goto(`/${SLUG}`);
    await expect(page.locator(".e2e-first")).toHaveCSS("color", "rgb(1, 2, 3)");
    // ...and does not leak to the document: the property is set on the region, not on <html>.
    const onRoot = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--e2e-ink").trim(),
    );
    expect(onRoot).toBe("");
  });
});
