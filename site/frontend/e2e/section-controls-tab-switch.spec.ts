import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * The per-element controls tab FOLLOWS the caret when the author switches elements.
 *
 * Why this exists (BACKLOG-0028, v0.9.95). The reveal effect in SectionEditor hides the tab
 * on every element switch, waits past the padding-breathe, re-measures the active element
 * and fades the tab back in. Its dependency list was a silenced `exhaustive-deps` for two
 * months; 0232 made it name `placeControlsTab` honestly. A dependency list that is wrong
 * here fails SILENTLY — the tab either never re-appears or re-appears at the previous
 * element's position — and nothing but a browser can see it.
 *
 * What is asserted is the contract, measured: after each switch the tab is revealed
 * (`data-ready`) and `--tlr-active-top` is the NEW element's top (less the 5px ring inset,
 * rounded as placeControlsTab rounds); on the headline — the one element with no controls —
 * the tab is hidden.
 *
 * Regression check, cheaply: were the effect keyed on stale inputs, the second assertion
 * reads the first paragraph's top (they differ by a full line) — so the spec cannot pass
 * against a tab that does not move.
 */

const SLUG = "e2e-controls-switch";
const RING_INSET_PX = 5;

async function freshPage(request: APIRequestContext): Promise<void> {
  // Idempotent: reuse the page if an earlier run left it, and reset it to an EMPTY block
  // stack so this run authors the only Section on it (the fixtures.setup.ts pattern).
  const found = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (!found.ok()) {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: "E2E Controls Switch", html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.status(), await created.text()).toBe(201);
  }
  const reset = await request.put(`/api/pages/${SLUG}`, {
    data: { title: "E2E Controls Switch", html: "", js: "", scss: "", content_mode: "blocks", blocks: [] },
  });
  expect(reset.status(), await reset.text()).toBe(200);
}

/** The tab's committed top vs. the active element's measured top, both relative to the shell. */
async function tabVsElement(page: Page, lineIndex: number) {
  return page.evaluate(
    ({ i, inset }) => {
      const root = document.querySelector(".tlr-sec-editor-shell") as HTMLElement;
      const line = document.querySelectorAll(".tlr-sec-line-text")[i] as HTMLElement;
      const shell = root.getBoundingClientRect();
      return {
        committed: parseFloat(getComputedStyle(root).getPropertyValue("--tlr-active-top")),
        expected: Math.round(line.getBoundingClientRect().top - shell.top - inset),
      };
    },
    { i: lineIndex, inset: RING_INSET_PX },
  );
}

test.describe("the controls tab follows an element switch", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(90000);
    await freshPage(page.request);
    await page.goto("/");
    await page.evaluate(() => window.sessionStorage.clear());
  });

  test("it re-reveals at each newly active paragraph and hides on the headline", async ({ page }) => {
    await page.goto(`/workbench/${SLUG}/content`);
    await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
    await page.getByRole("button", { name: /^section/i }).click();

    const lines = page.locator(".tlr-sec-line-text");
    await expect(lines.first()).toBeVisible();
    await lines.first().click();
    await page.keyboard.type("A headline");
    await page.keyboard.press("Enter");
    await page.keyboard.type("The first paragraph.");
    await page.keyboard.press("Enter");
    await page.keyboard.type("The second paragraph, one line below.");

    const tab = page.locator(".tlr-sec-spine-active");
    await expect(page.locator(".tlr-sec-spine-active[data-ready]")).toBeVisible();

    // Now on the SECOND paragraph (index 2). The tab must sit on it.
    let at = await tabVsElement(page, 2);
    expect(at.committed).toBeCloseTo(at.expected, 0);
    const secondTop = at.committed;

    // Switch to the FIRST paragraph (index 1): hidden during the settle, then revealed there.
    await lines.nth(1).click();
    await expect(page.locator(".tlr-sec-spine-active[data-ready]")).toBeVisible();
    await expect(async () => {
      at = await tabVsElement(page, 1);
      expect(at.committed).toBeCloseTo(at.expected, 0);
    }).toPass({ timeout: 5000 });
    expect(at.committed).toBeLessThan(secondTop);

    // The headline has no controls: the tab must not be revealed there.
    await lines.nth(0).click();
    await expect(tab).not.toHaveAttribute("data-ready");

    // And back to the second paragraph — revealed again, at its own position.
    await lines.nth(2).click();
    await expect(page.locator(".tlr-sec-spine-active[data-ready]")).toBeVisible();
    await expect(async () => {
      at = await tabVsElement(page, 2);
      expect(at.committed).toBeCloseTo(at.expected, 0);
    }).toPass({ timeout: 5000 });
  });
});
