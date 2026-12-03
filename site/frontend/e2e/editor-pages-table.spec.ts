import { expect, test, type Page } from "@playwright/test";

// E2E for the grouped pages-table + the pillar cap — the 2026-06-09 testing-debt
// (Table binding search/3-state-sort/cell-ctx + the grouped-vs-flat view). Unit
// tests cover the pure view-model (page-tree.test.ts); this proves the rendered
// Table behaves in a real browser against the pages fixtures.setup.ts provisions —
// NOT against seed data, which is a product decision that can and did move underneath it.

// Content → Pages (ADR-0105). Scoped to the tab panel: Tags left the Pages SeamBand for its own
// Content tab, so this is the route's only table again, but the scope keeps the assertions off
// the chrome above it.
function pagesPane(page: Page) {
  return page.locator(".tlr-admin-tabpanel");
}

test.describe("Pages table — grouped order, search, 3-state sort", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/workbench/content");
    await expect(pagesPane(page).getByRole("table")).toBeVisible();
  });

  test("global search filters rows across columns", async ({ page }) => {
    const search = pagesPane(page).getByPlaceholder("Search…");
    // A single TOKEN, not a phrase: the box matches substrings per field, so "winter sessions"
    // (with the space) matches neither the slug `winter-sessions` nor a field containing both
    // words — and the table then shows its empty state, which is what this assertion was
    // really failing on. "winter" is answered by exactly one row.
    await search.fill("winter");
    await expect(pagesPane(page).getByRole("row", { name: /winter sessions/i })).toBeVisible();
    await expect(pagesPane(page).getByRole("row", { name: /^visit/i })).toHaveCount(0);
    await search.fill("");
    await expect(pagesPane(page).getByRole("row", { name: /^visit/i })).toBeVisible();
  });

  test("3-state sort on Title: asc → desc → cleared, and sorting flattens indent", async ({ page }) => {
    const header = pagesPane(page).getByRole("button", { name: /^title/i });
    await header.click();
    await expect(pagesPane(page).getByRole("columnheader", { name: /title/i })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    await header.click();
    await expect(pagesPane(page).getByRole("columnheader", { name: /title/i })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    // While sorted, the grouped indent is dropped (flat list).
    await expect(pagesPane(page).locator(".tlr-admin-indent")).toHaveCount(0);
    await header.click();
    await expect(pagesPane(page).getByRole("columnheader", { name: /title/i })).toHaveAttribute(
      "aria-sort",
      "none",
    );
    // Cleared → back to grouped order. The children are COLLAPSED under their pillars now
    // (BACKLOG-0032), so returning to the grouped view is no longer the same thing as the
    // indent coming back: this asserted `.tlr-admin-indent` was visible here, and that was
    // the pre-collapse contract.
    await expect(pagesPane(page).locator(".tlr-admin-indent")).toHaveCount(0);

    // Opening the pillar brings its child — and the indent — back in place. This is the
    // only browser-level proof the collapse has: its unit tests cover the pure predicate
    // (`isCollapsedChild`), and this package has no component-test tooling, so the rendered
    // disclosure is reachable nowhere else.
    await pagesPane(page).getByRole("button", { name: /^expand our story/i }).click();
    await expect(pagesPane(page).locator(".tlr-admin-indent").first()).toBeVisible();
    await expect(pagesPane(page).getByRole("row", { name: /winter sessions/i })).toBeVisible();
  });

  test("at the pillar cap, the New-page panel signals the limit", async ({ page }) => {
    await page.getByRole("button", { name: "+Page" }).click(); // standardized add control
    await expect(page.getByRole("dialog", { name: /new page/i })).toBeVisible();
    await expect(page.getByText(/five pillars reached/i)).toBeVisible();
  });

  // 2026-08-17 — the row-divider used to be a `border-bottom` on `.table tbody td`, and
  // border-box height includes the border: the real content budget was 52 − 8(padding) −
  // 1(border) = 43px, one px short of the 44px ReorderControls icon buttons need. Home is
  // the ONE row with no reorder controls (it can't be reordered), so it alone fit inside 43px
  // and rendered at the true 52px floor; every OTHER row needed 44px and grew to 53px — a 1px
  // gap between "home" and everything else that read as misaligned row borders. (The title
  // cell's disclosure/expand affordance was the first suspect and measured clean — its own
  // cell landed exactly on the 52px floor throughout; the actions cell was the actual culprit.)
  // Fixed by moving the divider to a box-shadow, which never consumes box-model space. Real
  // layout, so this is unit-test-blind by construction; only a browser proves it.
  // Asserted within 1px, not exact equality: a sub-pixel (~0.5px) residual survives even
  // after the real fix, most likely `border-collapse: collapse`'s own well-documented
  // rounding behavior — tried and ruled out `line-height` as the source. Below the
  // threshold anyone could actually see, and a world apart from the full 1px (52 vs 53)
  // gap this test exists to catch, which WAS visible. Chasing the sub-pixel residual
  // further is not worth the risk of a speculative CSS change with no confirmed cause.
  test("the home row (no reorder controls) renders about the same height as a reorderable row", async ({
    page,
  }) => {
    const homeRow = pagesPane(page).getByRole("row", { name: /^home/i });
    const reorderableRow = pagesPane(page).getByRole("row", { name: /^about/i });
    await expect(homeRow).toBeVisible();
    await expect(reorderableRow).toBeVisible();
    const homeBox = await homeRow.boundingBox();
    const reorderableBox = await reorderableRow.boundingBox();
    expect(homeBox).not.toBeNull();
    expect(reorderableBox).not.toBeNull();
    expect(Math.abs(homeBox!.height - reorderableBox!.height)).toBeLessThan(1);
  });
});
