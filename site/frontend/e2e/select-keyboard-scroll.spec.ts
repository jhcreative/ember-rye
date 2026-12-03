import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * The Select primitive keeps the KEYBOARD-highlighted option in view in a long list.
 *
 * Why this exists (BACKLOG-0028, v0.9.95). The scroll-into-view effect used to build the
 * option's id through a helper the dependency list could not see, behind a silenced
 * `exhaustive-deps`; 0232 inlined it from the stable `fieldId`. The failure this guards is
 * silent and only visible in a real layout: the highlight walks off the bottom of the capped
 * (4.5-row) listbox while the author presses ArrowDown, and Enter commits something they
 * cannot see. jsdom has no layout, so this is a browser check.
 *
 * Subject: the 60-region StatesSelect on Site → Contact — the longest list in core, no module
 * needed. The list is closed with Escape (reverts, commits nothing), so the site's contact
 * settings are untouched.
 */

async function openRegions(page: Page): Promise<{ combo: Locator; listbox: Locator }> {
  await page.goto("/workbench/site/contact");
  const combo = page.getByRole("combobox", { name: /state \/ region/i });
  await expect(combo).toBeVisible();
  await combo.click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  return { combo, listbox };
}

/** Is the combobox's active descendant fully inside the listbox's visible box? */
async function activeIsInView(combo: Locator): Promise<{ inView: boolean; id: string | null }> {
  return combo.evaluate((el) => {
    const id = el.getAttribute("aria-activedescendant");
    const opt = id ? document.getElementById(id) : null;
    const lb = opt?.closest('[role="listbox"]') as HTMLElement | null;
    if (!opt || !lb) return { inView: false, id };
    const o = opt.getBoundingClientRect();
    const l = lb.getBoundingClientRect();
    return { inView: o.top >= l.top - 1 && o.bottom <= l.bottom + 1, id };
  });
}

test.describe("Select — the keyboard highlight stays in view", () => {
  test("ArrowDown past the visible rows, End and Home each scroll the highlight into view", async ({
    page,
  }) => {
    const { combo, listbox } = await openRegions(page);

    // Precondition, stated: the list really is capped and scrollable, or nothing here is tested.
    const scrollable = await listbox.evaluate((el) => el.scrollHeight > el.clientHeight + 10);
    expect(scrollable, "the regions listbox should be taller than its capped height").toBe(true);
    const startScroll = await listbox.evaluate((el) => el.scrollTop);

    // Twelve steps is well past the 4.5 visible rows.
    for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowDown");
    await expect(async () => {
      const r = await activeIsInView(combo);
      expect(r.id).toMatch(/-opt-\d+$/);
      expect(r.inView, `highlighted option ${r.id} is outside the listbox`).toBe(true);
    }).toPass({ timeout: 3000 });
    expect(await listbox.evaluate((el) => el.scrollTop)).toBeGreaterThan(startScroll);

    await page.keyboard.press("End");
    await expect(async () => {
      const r = await activeIsInView(combo);
      expect(r.inView, `End: ${r.id} is outside the listbox`).toBe(true);
    }).toPass({ timeout: 3000 });

    await page.keyboard.press("Home");
    await expect(async () => {
      const r = await activeIsInView(combo);
      expect(r.id).toMatch(/-opt-\d+$/);
      expect(r.inView, `Home: ${r.id} is outside the listbox`).toBe(true);
    }).toPass({ timeout: 3000 });

    // Leave nothing behind: Escape closes and reverts, committing no region.
    await page.keyboard.press("Escape");
    await expect(combo).toHaveAttribute("aria-expanded", "false");
  });
});
