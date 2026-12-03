import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// BACKLOG-0283a: a module pillar has no Page tab; its settings open from the header.
//
// John, 2026-09-30: "'Page' moves out of tabs, 'Analytics' in. Page becomes blue text link in
// header which opens our side panel primitive", and "side panel for modules with config part is
// sufficient and just skip the right hand uneditable side".

const bar = (page: Page) =>
  page.getByRole("navigation", { name: "Page sections" });
const panel = (page: Page) =>
  page.getByRole("dialog", { name: "Page settings" });

async function title(
  request: APIRequestContext,
  slug: string,
): Promise<string> {
  return (
    (await (await request.get(`/api/pages/${slug}?preview=1`)).json()) as {
      title: string;
    }
  ).title;
}

for (const pillar of ["shop", "blog"]) {
  test(`${pillar}: no Page tab, the bare address opens the console, and the header opens the settings`, async ({
    page,
  }) => {
    await page.goto(`/workbench/${pillar}`);
    await expect(page, "the bare address opens the console").toHaveURL(
      new RegExp(`/workbench/${pillar}/module$`),
    );
    await expect(
      bar(page).getByRole("link", { name: "Page", exact: true }),
    ).toHaveCount(0);

    await page.getByRole("link", { name: "Page settings" }).click();
    await expect(page).toHaveURL(/[?&]panel=page\b/);
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByLabel(/Title$/)).toBeVisible();
    // The config only: the read-only Pattern column stays out of the panel.
    await expect(
      panel(page).getByRole("heading", { name: "Pattern" }),
    ).toHaveCount(0);
    await expect(
      panel(page).getByRole("link", { name: /^View/ }),
    ).toBeVisible();

    // Back closes it.
    await page.goBack();
    await expect(panel(page)).toBeHidden();
    await expect(page).not.toHaveURL(/panel=page/);
  });
}

test("closing the panel saves what was typed in it", async ({
  page,
  request,
}) => {
  const before = await title(request, "shop");
  await page.goto("/workbench/shop/module?panel=page");
  await expect(panel(page), "the panel deep-links").toBeVisible();
  const field = panel(page).getByLabel(/Title$/);
  const edited = `${before} Edited`;
  try {
    await field.fill(edited);
    await page.keyboard.press("Escape");
    await expect(panel(page)).toBeHidden();
    await expect
      .poll(() => title(request, "shop"), {
        message: "the title typed in the panel is saved",
      })
      .toBe(edited);
  } finally {
    await page.goto("/workbench/shop/module?panel=page");
    await panel(page)
      .getByLabel(/Title$/)
      .fill(before);
    await page.keyboard.press("Escape");
    await expect.poll(() => title(request, "shop")).toBe(before);
  }
});

test("a plain page keeps its Page tab", async ({ page }) => {
  await page.goto("/workbench/about");
  await expect(
    bar(page).getByRole("link", { name: "Page", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Page settings" })).toHaveCount(
    0,
  );
});
