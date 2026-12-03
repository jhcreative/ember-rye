import { expect, test } from "@playwright/test";

import { measure, settle } from "./workbench-walk";

// BACKLOG-0268 AC-1, the hand-built half: a closed month's statement sheet at 390px. A cold
// instance has no closed month, so this is the opt-in data project's (PR #240): it runs on a
// disposable instance seeded by tools/clienttest/seed-gate.sh.

test.describe("BACKLOG-0268: a statement sheet at 390px (seeded)", () => {
  // AC-1, the hand-built half: a closed month's statement sheet (the seeded log closes one).
  test("a statement sheet does not scroll sideways at 390px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page, "/workbench/audience/statements");
    const month = page
      .locator("a[href*='/workbench/audience/statements/']")
      .first();
    expect(
      await month.count(),
      "the seeded log has a closed month to open",
    ).toBeGreaterThan(0);
    const href = (await month.getAttribute("href"))!;
    await settle(page, new URL(href, page.url()).pathname);
    expect(await measure(page, href)).toEqual([]);
  });
});
