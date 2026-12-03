import { expect, test, type Page } from "@playwright/test";

// BACKLOG-0004 — narrow and short viewports, MEASURED.
//
// THE TOOLING GAP WAS THE STORY. Seven refinement cycles shipped without one measurement at a
// narrow width, and the reason was recorded honestly at the time: *"`resize_window` does not
// move this viewport (`outerHeight === innerHeight`), so every measurement in cycle seven is
// at one size only. The mobile wrap of the new item grid and evidence grid is reasoned, not
// seen."* BP-3 makes the phone first-class and PQ-15/PQ-16 are geometry policies, so
// "reasoned, not seen" is the gap between a policy and a fact.
//
// Promising to look again does not fix a viewport that cannot be driven. A Playwright project
// CAN be driven — the viewport is set on the context, not asked of a window manager — so this
// file is the repeatable measurement, and it runs in CI rather than depending on anyone
// remembering.
//
// It runs at TWO sizes, and the second is not an afterthought:
//   · NARROW (390×844) — a phone. The wrap case.
//   · SHORT  (1280×600) — a laptop with browser chrome, or a window that is not maximised.
//     Cycle four found three defects by measurement that reading had passed, including a hero
//     overlap written as a `< 600px` override that reproduced at 1270 × 747 because the
//     variable was viewport HEIGHT. A width-only pass would have missed it again.
//
// WHAT IT ASSERTS, and why these and not screenshots: horizontal overflow and overlap are
// FACTS, checkable without a human and stable across a font tweak. A screenshot diff would go
// red on every legitimate change and teach everyone to ignore it.

/** Every surface cycle seven shipped without a narrow measurement, plus the public pages a
 *  visitor actually lands on. Admin routes need the shared session, which these projects
 *  inherit from `storageState` like the rest of the suite. */
const PUBLIC_SURFACES = [
  { path: "/", name: "home" },
  { path: "/about", name: "a content page" },
];

const ADMIN_SURFACES = [
  { path: "/workbench", name: "the pages table" },
  { path: "/workbench/about/content", name: "the content editor" },
  { path: "/workbench/about/media", name: "the Images tab (Galleries view)" },
  { path: "/workbench/about/page", name: "the Page tab form" },
];

/**
 * Does the DOCUMENT scroll horizontally?
 *
 * The one measurement that catches most narrow-viewport defects, and PQ-15 states it as a
 * rule: wide content scrolls inside its OWN container, and the page body never scrolls
 * horizontally. A one-pixel tolerance because sub-pixel layout rounding is not a defect.
 *
 * It also names the WIDEST OFFENDER when it fails. "The page scrolls sideways" sends someone
 * hunting; "`.tlr-admin-image-grid` is 470px in a 390px viewport" does not.
 */
async function horizontalOverflow(page: Page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const over = doc.scrollWidth - doc.clientWidth;
    if (over <= 1) return { over: 0, culprit: null as string | null, width: 0 };
    let culprit: Element | null = null;
    let widest = 0;
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const r = el.getBoundingClientRect();
      // `right` beyond the viewport is what actually extends the scroll area; an element
      // merely WIDE inside its own scroller is fine and is what PQ-15 asks for.
      if (r.right > doc.clientWidth + 1 && r.width > widest) {
        widest = r.width;
        culprit = el;
      }
    }
    const name = culprit
      ? `${culprit.tagName.toLowerCase()}${culprit.className && typeof culprit.className === "string" ? `.${culprit.className.trim().split(/\s+/).join(".")}` : ""}`
      : null;
    return { over, culprit: name, width: Math.round(widest) };
  });
}

/** A surface that rendered nothing cannot overflow, and a green reading of it is not a
 *  reading (PP-10: a green result whose precondition was absent is not a result). */
async function assertRendered(page: Page, name: string) {
  const bodyText = await page.evaluate(() => document.body.innerText.trim().length);
  expect(bodyText, `${name} rendered no text at all — nothing was measured`).toBeGreaterThan(0);
}

async function measure(page: Page, path: string, name: string) {
  await page.goto(path);
  await assertRendered(page, name);
  const { over, culprit, width } = await horizontalOverflow(page);
  expect(
    over,
    `${name} (${path}) scrolls horizontally by ${over}px` +
      (culprit ? ` — widest offender: ${culprit} at ${width}px` : "") +
      `. PQ-15: wide content scrolls inside its OWN container; the page body never does.`,
  ).toBe(0);
}

for (const { path, name } of PUBLIC_SURFACES) {
  test(`${name} does not scroll horizontally`, async ({ page }) => {
    await measure(page, path, name);
  });
}

for (const { path, name } of ADMIN_SURFACES) {
  test(`${name} does not scroll horizontally`, async ({ page }) => {
    await measure(page, path, name);
  });
}

test("the editor's tab bar stays reachable — no tab is pushed off-screen", async ({ page }) => {
  // The wrap case stated as a behaviour rather than a look. A tab that has wrapped is fine; a
  // tab whose left edge is past the right edge of the viewport is unreachable, and on a phone
  // there is no horizontal scroll to go and find it.
  await page.goto("/workbench/about/content");
  const tabs = page.locator("a[role='tab'], [role='tablist'] a, nav a[aria-current]");
  const count = await tabs.count();
  test.skip(count === 0, "no tab bar on this surface — nothing to measure");

  const offscreen = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    return Array.from(document.querySelectorAll("a[role='tab'], [role='tablist'] a"))
      .filter((el) => el.getBoundingClientRect().left >= width - 1)
      .map((el) => (el.textContent ?? "").trim());
  });
  expect(offscreen, `these tabs start beyond the right edge and cannot be reached`).toEqual([]);
});

test("no interactive control is narrower than the touch target floor", async ({ page }, info) => {
  // WCAG 2.5.8 (AA, 2.2) puts the minimum target at 24×24 CSS px. Asserted at NARROW only:
  // it is a pointer-precision rule about fingers, and PQ-10 says WCAG is the floor and the
  // pointer experience is the product. Buttons that are hidden, or zero-sized because their
  // container is collapsed, are not targets and are skipped rather than failed.
  test.skip(info.project.name !== "chromium-narrow", "a touch-target rule — narrow only");
  await page.goto("/workbench/about/media");

  // WAIT FOR THE SURFACE BEFORE MEASURING IT (2026-08-07). `page.goto` resolves on `load`,
  // which is before React has rendered the panes — so the evaluate below raced hydration and,
  // when it won, queried a document with almost no controls in it and passed on having nothing
  // to measure. That is the false green `axe.ts` already refuses for scans, arriving here by a
  // different route: this file passed locally on two consecutive cold runs and failed in CI on
  // the same commit, which is the signature of a race rather than a difference in the product.
  //
  // Measured to confirm rather than assumed: with this wait in place the SAME 28 controls the
  // CI run named are found locally, at the same heights (16 / 18 / 22 px). The defect is real
  // and platform-independent; only its detection was intermittent.
  //
  // The wait is on the CONTROLS, not on a heading — the first attempt anchored on the "Images"
  // heading and timed out at 390px, because this surface does not lay out the same way narrow
  // as it does wide, which is the entire reason this project exists. Anchoring on the thing the
  // test measures cannot drift away from what is being measured.
  await expect
    .poll(() => page.locator("button.tlr-media-panel-add").count(), {
      message:
        "the media tab never rendered its controls — measuring now would pass on an empty page",
    })
    .toBeGreaterThan(0);

  const tooSmall = await page.evaluate(() => {
    const FLOOR = 24;

    // MEASURE THE TARGET, NOT THE INK (ADR-0065). WCAG 2.5.8 is about the region that responds
    // to a pointer, so a control whose drawn box is 18px but whose hit region is 24px PASSES —
    // and reading `getBoundingClientRect()` alone would report it as a violation and push the
    // fix toward resizing the visible control, which is a design change the criterion never
    // asked for.
    //
    // Only an element that DECLARES `--tlr-hit-target` has its `::after` counted. That property
    // is set by the `tlr-hit-target` mixin, together with the pseudo, and nowhere else — so a
    // decorative `::after` somewhere else in the app can never be read as a hit region. Declare
    // the property without the pseudo and this still fails, which is the direction that keeps
    // it honest.
    const targetBox = (el: Element) => {
      const r = el.getBoundingClientRect();
      let w = r.width;
      let h = r.height;
      if (getComputedStyle(el).getPropertyValue("--tlr-hit-target").trim()) {
        const after = getComputedStyle(el, "::after");
        w = Math.max(w, parseFloat(after.width) || 0);
        h = Math.max(h, parseFloat(after.height) || 0);
      }
      return { drawn: r, w, h };
    };

    return Array.from(document.querySelectorAll("button, a[href], input, select"))
      .map((el) => ({ el, ...targetBox(el) }))
      .filter(({ drawn, w, h }) => drawn.width > 0 && drawn.height > 0 && (w < FLOOR || h < FLOOR))
      .map(
        ({ el, drawn, w, h }) =>
          `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? `.${el.className.trim().split(/\s+/)[0]}` : ""} ` +
          `target ${Math.round(w)}×${Math.round(h)} (drawn ${Math.round(drawn.width)}×${Math.round(drawn.height)}) ` +
          `"${(el.textContent ?? "").trim().slice(0, 24)}"`,
      );
  });
  expect(
    tooSmall,
    "controls below the 24×24 WCAG 2.5.8 target floor — the fix is `@include tlr-hit-target` " +
      "(ADR-0065), which grows the hit region and leaves the drawn control untouched",
  ).toEqual([]);
});
