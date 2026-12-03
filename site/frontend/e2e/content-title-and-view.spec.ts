import { expect, test } from "@playwright/test";

// BACKLOG-0309 (John, 2026-10-01): "the page title should wrap to content width and more
// importantly the 'view' link should ALWAYS be visible - maybe center underneath page title".
// A draft page with a very long title, made for this spec and deleted after it.

const SLUG = "e2e-long-title-0309";
const TITLE =
  "The Apothecary in Your Yard | Going Rogue with April Hunter | GenX Hits Menopause, Episode Forty-Two, With Notes";

test.beforeAll(async ({ request }) => {
  const found = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (!found.ok()) {
    const made = await request.post("/api/pages", {
      data: {
        slug: SLUG,
        title: TITLE,
        nav_area: "private",
        html: "",
        js: "",
        scss: "",
      },
    });
    expect(made.status(), await made.text()).toBe(201);
  }
});

test.afterAll(async ({ request }) => {
  await request.delete(`/api/pages/${SLUG}`);
});

for (const viewport of [
  { width: 1233, height: 700 },
  { width: 390, height: 760 },
]) {
  test(`a long title wraps inside the panel and View stays visible under it, at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto(`/workbench/${SLUG}/content`);
    const title = page.locator(
      ".tlr-workbench-page-heading-block .tlr-page-title-display",
    );
    await expect(title).toHaveText(TITLE);
    const view = page.locator(
      ".tlr-workbench-page-heading-block .tlr-page-title-view",
    );
    await expect(view).toBeVisible();
    await expect(view).toBeInViewport();

    const m = await title.evaluate((h) => {
      const r = h.getBoundingClientRect();
      const panel = h.closest(".tlr-admin-tabpanel")!.getBoundingClientRect();
      return {
        height: r.height,
        lineHeight: parseFloat(getComputedStyle(h).lineHeight),
        left: r.left,
        right: r.right,
        panelLeft: panel.left,
        panelRight: panel.right,
        bottom: r.bottom,
      };
    });
    expect(m.height, "the title wraps").toBeGreaterThan(m.lineHeight * 1.5);
    expect(m.left, "inside the panel").toBeGreaterThanOrEqual(m.panelLeft - 1);
    expect(m.right, "inside the panel").toBeLessThanOrEqual(m.panelRight + 1);
    const v = (await view.boundingBox())!;
    expect(v.y, "View sits under the title").toBeGreaterThanOrEqual(
      m.bottom - 1,
    );
    const centreTitle = (m.left + m.right) / 2;
    expect(
      Math.abs(v.x + v.width / 2 - centreTitle),
      "…centred under it",
    ).toBeLessThan(4);
  });
}
