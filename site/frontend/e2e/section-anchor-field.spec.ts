/**
 * BACKLOG-0425 AC-4 — the Section editor's Anchor field: set it, save, reload, the public h2
 * carries it; edit the heading, the id is unchanged. And a draft the API would refuse shows the
 * rule inline and is never sent (AC-3, PQ-21).
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

const SLUG = "e2e-section-anchor-field";

async function freshPage(request: APIRequestContext) {
  const found = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (!found.ok()) {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: "E2E Section Anchor", html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.status(), await created.text()).toBe(201);
  }
  const put = await request.put(`/api/pages/${SLUG}`, {
    data: {
      title: "E2E Section Anchor",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      blocks: [
        {
          type: "section",
          headline: { type: "h2", inlines: [{ text: "Point of View" }] },
          content: [{ type: "p", inlines: [{ text: "Where we stand." }] }],
        },
      ],
    },
  });
  expect(put.status(), await put.text()).toBe(200);
}

/** The Content tab's save, whichever lands it: the autosave, or leaving the tab. Armed BEFORE
 *  the edit, so an autosave that beats the tab switch is not missed. */
function armSave(page: Page) {
  const putDone = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${SLUG}`),
  );
  return async () => {
    await page.getByRole("link", { name: "Page", exact: true }).click();
    expect((await putDone).ok()).toBeTruthy();
  };
}

async function storedAnchor(request: APIRequestContext): Promise<unknown> {
  const page = await (await request.get(`/api/pages/${SLUG}?preview=1`)).json();
  return page.blocks[0].anchor ?? null;
}

test.describe("BACKLOG-0425 — the Section's Anchor field", () => {
  test.beforeEach(async ({ request }) => {
    await freshPage(request);
  });

  test("set, save, reload: the public h2 carries it, and keeps it when the heading changes", async ({ page }) => {
    test.setTimeout(90000);
    await page.goto(`/workbench/${SLUG}/content`);
    const field = page.getByRole("textbox", { name: "Anchor", exact: true });
    await expect(field).toBeVisible();
    await expect(field).toHaveValue("");
    // The default value is the first help (PQ-26): the id the heading carries today.
    await expect(field).toHaveAttribute("placeholder", "point-of-view");

    const saveAnchor = armSave(page);
    await field.fill("pov");
    await saveAnchor();
    expect(await storedAnchor(page.request)).toBe("pov");

    await page.goto(`/workbench/${SLUG}/content`);
    await expect(page.getByRole("textbox", { name: "Anchor", exact: true })).toHaveValue("pov");
    await page.goto(`/${SLUG}`);
    await expect(page.locator("h2#pov")).toHaveText("Point of View");

    // Edit the heading: the id stays.
    await page.goto(`/workbench/${SLUG}/content`);
    const headline = page.getByRole("textbox", { name: /^Section headline/ });
    const saveHeading = armSave(page);
    await headline.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Revised");
    await expect(headline).toHaveText("Point of View Revised");
    await saveHeading();
    await page.goto(`/${SLUG}`);
    await expect(page.locator("h2#pov")).toHaveText("Point of View Revised");
  });

  test("a draft the API would refuse shows the rule at the field and is never sent", async ({ page }) => {
    await page.goto(`/workbench/${SLUG}/content`);
    const field = page.getByRole("textbox", { name: "Anchor", exact: true });
    await field.fill("Pov");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("alert")).toHaveText(
      "Lowercase letters, digits and hyphens, starting with a letter. Not saved.",
    );
    await field.fill("tlr-pov");
    await expect(page.getByRole("alert")).toContainText("reserved for the page's own ids");
    // Nothing invalid was sent; emptying the field is valid and means no anchor.
    await field.fill("");
    await expect(field).not.toHaveAttribute("aria-invalid", "true");
    expect(await storedAnchor(page.request)).toBeNull();
  });
});
