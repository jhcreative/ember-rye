import { expect, test } from "@playwright/test";

// BACKLOG-0297 (John, 2026-10-01) — the Workbench's panel headlines and the page editor's header
// headline are 20% smaller at the heaviest Workbench weight, in boxes the same height as before;
// and the page editor's Fitting column is as wide as a Page Title field that holds 60 characters.
//
// Asserted by RATIO, not by pixel: the panel h2 is fluid (a vw clamp), so its pixel size moves
// with the viewport, but "the box is the old line box" and "the text is 0.8 of it" do not.

const LINE_HEIGHT_HEADING = 1.03; // $tlr-line-height-heading
const BODY_LINE_HEIGHT = 1.6; // the crumb's inherited line-height

test.use({ viewport: { width: 1233, height: 800 } }); // John's snap

test("a panel headline: 600, and its box is the line box of a font 1.25× its size", async ({
  page,
}) => {
  await page.goto("/workbench/about");
  const h2 = page.locator(".tlr-section-head h2").first();
  await expect(h2).toHaveText("Fitting");
  const m = await h2.evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      weight: s.fontWeight,
      size: parseFloat(s.fontSize),
      height: el.getBoundingClientRect().height,
      padTop: parseFloat(s.paddingTop),
      padBottom: parseFloat(s.paddingBottom),
    };
  });
  expect(m.weight).toBe("600");
  // Old box = (size / 0.8) × line-height: the size before the cut, at the same line-height.
  expect(m.height).toBeCloseTo((m.size / 0.8) * LINE_HEIGHT_HEADING, 0);
  expect(m.padTop).toBeGreaterThan(0);
  expect(Math.abs(m.padTop - m.padBottom)).toBeLessThan(0.5);
});

test("the header headline: 600 at 1.12rem, in the line box 1.4rem had", async ({
  page,
}) => {
  await page.goto("/workbench/about");
  const crumb = page.locator(".tlr-site-crumb-title");
  await expect(crumb).toBeVisible();
  const m = await crumb.evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      weight: s.fontWeight,
      size: parseFloat(s.fontSize),
      height: el.getBoundingClientRect().height,
    };
  });
  const rem = await page.evaluate(() =>
    parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  expect(m.weight).toBe("600");
  expect(m.size).toBeCloseTo(1.12 * rem, 1);
  expect(m.height).toBeCloseTo(1.4 * rem * BODY_LINE_HEIGHT, 0);
});

test("the Fitting column fits a 60-character title, and every other field fills the column", async ({
  page,
}) => {
  await page.goto("/workbench/about");
  const title = page.getByLabel("Page Title", { exact: true });
  await expect(title).toBeVisible();
  const m = await title.evaluate((input) => {
    const s = getComputedStyle(input);
    const span = document.createElement("span");
    span.style.cssText =
      "position:absolute;left:0;top:0;white-space:pre;visibility:hidden";
    span.style.font = s.font;
    const width = (t: string) => {
      span.textContent = t;
      return span.getBoundingClientRect().width;
    };
    document.body.append(span);
    const caps = width(
      "THE MATERIA: HEMP SEED OIL AND THE ENDOCANNABINOID SYSTEM AB",
    ); // 60
    const prose = width(
      "Your body already knows what it needs, botanical oils made fo",
    ); // 60
    span.remove();
    const textBox =
      input.clientWidth -
      parseFloat(s.paddingLeft) -
      parseFloat(s.paddingRight);
    const column = input.closest(".tlr-config-grid--page > *") as HTMLElement;
    // Placement is half of a paired row (it fills what Status leaves); measured on its own below.
    const fields = Array.from(
      column.querySelectorAll<HTMLElement>("textarea, input[type='text']"),
    ).filter((f) => !f.closest(".tlr-page-parent"));
    const parent = column.querySelector<HTMLElement>(".tlr-page-parent");
    const status = parent?.parentElement
      ?.lastElementChild as HTMLElement | null;
    return {
      textBox,
      caps,
      prose,
      columnWidth: column.getBoundingClientRect().width,
      fieldWidths: fields.map((f) => f.getBoundingClientRect().width),
      titleWidth: input.getBoundingClientRect().width,
      titleRight: input.getBoundingClientRect().right,
      placementWidth: parent?.getBoundingClientRect().width ?? 0,
      rowRight: status?.getBoundingClientRect().right ?? 0,
    };
  });
  expect(m.caps, "sixty capitals fit with no scroll").toBeLessThanOrEqual(
    m.textBox,
  );
  expect(
    m.prose,
    "sixty characters of a title fit with no scroll",
  ).toBeLessThanOrEqual(m.textBox);
  // No sprawl either: the title field is about 60ch, not the old 418px nor the whole screen.
  expect(m.titleWidth).toBeLessThan(600);
  expect(m.fieldWidths.length).toBeGreaterThanOrEqual(3);
  for (const w of m.fieldWidths)
    expect(w, "each field fills the Fitting column").toBeCloseTo(
      m.titleWidth,
      0,
    );
  // Placement + Status span the column: Placement is past its old 300px cap and the pair ends
  // where the title ends.
  expect(m.placementWidth).toBeGreaterThan(300);
  expect(m.rowRight).toBeCloseTo(m.titleRight, 0);
});
