import { expect, test, type Page } from "@playwright/test";

/**
 * The per-element controls tab is CONNECTED to the box it controls.
 *
 * Why this exists as its own file. The tab (▲ ▼ 🗑, above the active element's top-left)
 * is pure geometry: two offsets decide whether it reads as part of the box or as a sticker
 * near it. Both were wrong from `b1a7b0d` (2026-07-27) until John spotted it by eye — a
 * pixel of horizontal misalignment, and the box's own top border drawn straight through
 * the join. Nothing failed, because the whole `section-editor.spec.ts` bucket is
 * QUARANTINED, so the surface that owns this control has no live assertions at all.
 *
 * These two numbers are therefore asserted here, outside that bucket, at the only altitude
 * where they are real: computed geometry in a browser. A unit test cannot see a hairline.
 *
 * Deliberately narrow — it does not re-test the arrange gesture (that is the quarantined
 * bucket's job when it is repaired). It tests that the tab and the box are one object.
 */

const SLUG = process.env.E2E_BLOCKS_SLUG ?? "about";

/**
 * Author a paragraph and leave the caret in it, so the controls tab measures and appears.
 *
 * A seeded page's stack is EMPTY on a cold scaffold, so the Section is authored here rather
 * than assumed — the same reason fixtures.setup.ts exists. And it must be a PARAGRAPH: the
 * tab is gated on the active element being a `content` node (SectionEditor), so a headline
 * shows no tab at all. Enter from the headline is how an author reaches one.
 */
async function activateFirstParagraph(page: Page) {
  await page.goto(`/workbench/${SLUG}/content`);
  await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
  await page.getByRole("button", { name: /^section/i }).click();
  const headline = page.locator(".tlr-sec-line-text").first();
  await expect(headline).toBeVisible();
  await headline.click();
  await page.keyboard.type("A headline");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A paragraph the controls tab attaches to.");
  // The tab is hidden until its position has settled (data-ready gates the fade-in), so
  // waiting on the attribute is waiting on a FINAL measurement — not on an animation.
  await expect(page.locator(".tlr-sec-spine-active[data-ready]")).toBeVisible();
}

test.describe("the per-element controls tab is connected to its box", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(90000);
    await page.goto("/");
    await page.evaluate(() => window.sessionStorage.clear());
  });

  test("its left edge sits ON the box's left edge, not a pixel inside it", async ({
    page,
  }) => {
    await activateFirstParagraph(page);
    // Read the EXACT values, not the laid-out ones. getBoundingClientRect here is useless:
    // `placeControlsTab` writes Math.round(...) into --tlr-active-left while the box's own
    // edge is sub-pixel, so the realised positions carry up to a pixel of rounding residue
    // — precisely the size of the defect. A tolerance wide enough to survive the rounding
    // is wide enough to let the bug through, which an earlier draft of this test proved by
    // passing against the broken CSS. So compare the tab's computed `left` against the
    // custom property it is derived from; both are exact, and the bug was arithmetic on
    // that line (`+ 1px`), not a layout accident.
    const { tabLeft, activeLeft } = await page.evaluate(() => {
      const tab = document.querySelector(".tlr-sec-spine-active") as HTMLElement;
      const root = document.querySelector(".tlr-sec-editor-shell") as HTMLElement;
      return {
        tabLeft: getComputedStyle(tab).left,
        activeLeft: getComputedStyle(root).getPropertyValue("--tlr-active-left").trim(),
      };
    });
    expect(parseFloat(tabLeft)).toBeCloseTo(parseFloat(activeLeft), 2);
  });

  test("its bottom OVERLAPS the box's top border by exactly 1px, so no line runs between", async ({
    page,
  }) => {
    await activateFirstParagraph(page);
    // Same reasoning as above — measured geometry cannot resolve one pixel here. The
    // translate is what does the work: -100% lands the tab flush on the box's top edge,
    // leaving its 1px border drawn through the join; -100% + 1px covers it. So assert the
    // realised vertical offset against the element's own height, both exact.
    const overlap = await page.evaluate(() => {
      const tab = document.querySelector(".tlr-sec-spine-active") as HTMLElement;
      const m = new DOMMatrixReadOnly(getComputedStyle(tab).transform);
      // ty = -(height - overlap)  =>  overlap = height + ty
      return tab.offsetHeight + m.m42;
    });
    expect(overlap).toBeCloseTo(1, 1);
  });

  test("it paints ABOVE the box, or the overlap would be hidden by the border it erases", async ({
    page,
  }) => {
    await activateFirstParagraph(page);
    // The element at the tab's own centre must be the tab (or a child of it). If the ring
    // painted over it, the 1px overlap above would be decorative and the seam would return.
    const hit = await page.evaluate(() => {
      const t = document.querySelector(".tlr-sec-spine-controls");
      if (!t) return null;
      const r = t.getBoundingClientRect();
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return el ? Boolean(el.closest(".tlr-sec-spine-controls")) : null;
    });
    expect(hit).toBe(true);
  });
});
