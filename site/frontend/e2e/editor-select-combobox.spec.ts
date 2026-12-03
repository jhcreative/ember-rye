import { expect, test, type Page } from "@playwright/test";

// E2E for the custom Select combobox — the 2026-06-09 testing-debt P0. jsdom can't
// exercise its portal positioning + real keyboard focus, so this runs the actual
// component in a real browser against the live editor. See the Lane B test strategy:
// Playwright over jsdom for this control.
//
// RETARGETED 2026-08-04. These were fixme'd on 2026-07-26 as "the parent picker has no
// control with that accessible name" — correct, and the reason is that there IS no parent
// picker any more. The +Page dialog now carries ONE control, "Placement", which merges
// where-in-the-tree with which-nav-area (`placementOptions`, page-tree.ts). The product
// change was deliberate and better; the tests were disabled instead of followed.
//
// The SUBJECT is the Select primitive — open, filter, keyboard commit, Escape-reverts —
// so exercising it through Placement tests exactly what these were written to test.

async function openNewPagePanel(page: Page) {
  await page.goto("/workbench/content");
  await page.getByRole("button", { name: "+Page" }).click(); // standardized add control
  await expect(page.getByRole("dialog", { name: /new page/i })).toBeVisible();
}

function combobox(page: Page) {
  return page.getByRole("combobox", { name: /placement/i });
}

test.describe("Select combobox — the +Page placement picker", () => {
  test.beforeEach(async ({ page }) => {
    await openNewPagePanel(page);
  });

  test("opens a listbox with combobox a11y (expanded, listbox, options)", async ({ page }) => {
    const combo = combobox(page);
    await combo.click();
    await expect(combo).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("listbox")).toBeVisible();
    // Placement = [Pillar?] + one per existing pillar + Footer + Private (page-tree.ts).
    // Assert the invariant ends rather than a count that moves with the seed.
    const options = page.getByRole("option");
    expect(await options.count()).toBeGreaterThan(2);
    await expect(options.filter({ hasText: /^Footer$/ })).toHaveCount(1);
    await expect(options.filter({ hasText: /^Private$/ })).toHaveCount(1);
  });


  test("type-to-filter narrows the options to the match", async ({ page }) => {
    const combo = combobox(page);
    await combo.click();
    await combo.fill("foot");
    await expect(page.getByRole("option")).toHaveCount(1);
    await expect(page.getByRole("option").first()).toContainText(/footer/i);
  });


  test("keyboard: type, ArrowDown, Enter commits the value", async ({ page }) => {
    const combo = combobox(page);
    await combo.click();
    await combo.fill("priv");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("listbox")).toBeHidden();
    await expect(combo).toHaveValue(/private/i); // closed → shows the selected label
  });


  test("Escape closes the list and reverts the typed query (no commit)", async ({ page }) => {
    const combo = combobox(page);
    const committed = await combo.inputValue(); // the pre-selected pillar at the cap
    await combo.click();
    await combo.fill("vis");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toBeHidden();
    await expect(combo).toHaveValue(committed);
  });
});
