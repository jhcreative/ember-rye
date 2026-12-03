import { expect, test } from "@playwright/test";

// BACKLOG-0078's unexercised path, and BACKLOG-0081's narrow guard.
//
// 0078 shipped with an honest note: the "CTA Stay" choice was in the built bundle and the
// editor route loaded, but nobody had ever clicked it and inserted a block through the UI —
// "worth ten minutes before this ships to a client." John spent the ten minutes on 2026-08-12
// and found the editor rendering a raw browser button, because the component was written
// against four class names and only one of them had rules behind it.
//
// EVERY GATE WE HAVE PASSED ON THAT. Typecheck, 1259 vitest, 1143 pytest and eslint all treat
// a className as a string. What follows is the only kind of check that could have caught it:
// insert the block the way an author does, then look at what was drawn.
//
// This is not the general guard — that is 0081's static check, still open. This is the one
// surface, exercised end to end, so the specific defect cannot come back while the general
// one is built.

test.use({ video: "on" });

// The CONTENT tab, explicitly. `/workbench/<slug>` lands on Page (title, deck, cover); the
// block stack — and therefore the picker — lives one route down.
const PAGE = "/workbench/e2e-feed-panel/content";

test("BACKLOG-0078/0081: a CTA Stay inserted through the picker renders as Tailor chrome", async ({
  page,
}) => {
  await page.goto(PAGE);

  // The "+Panel" rail opens the block picker. Take the first one on the page — the assertion
  // is about what the picker INSERTS, not about where in the stack it lands.
  await page.getByRole("button", { name: "+Panel" }).first().click();

  const picker = page.getByRole("dialog");
  await expect(picker).toBeVisible();

  // The choice is named for what it does to the reader (John, 2026-08-12: "+CTA Stay" keeps
  // them here, "+ CTA Go" sends them away). Asserted by NAME because the rename is itself a
  // thing 0078's verification got wrong: the bundle-string check that passed had asserted
  // "Panel trigger", which was renamed hours later — so the string it verified was not the
  // string that shipped.
  await page.getByRole("tab", { name: "Audience" }).click(); // BACKLOG-0349
  await picker.getByText("CTA Stay", { exact: true }).click();

  // Step two of the picker: choose which already-configured feed it opens. A CTA Stay cannot
  // define a source — that is the whole constraint of 0078 — so this step is not optional.
  await expect(picker.getByText("CTA Stay — choose a feed")).toBeVisible();
  // Scoped to the SECONDARY pane: both panes stay mounted so each slide has content, and the
  // root list uses the same `.tlr-add-choice` class — an unscoped locator matches the block
  // list sitting parked off-screen behind this one.
  await picker.locator(".tlr-add-pane--secondary .tlr-add-choice").first().click();

  // The authoring body. THIS is what John saw go wrong.
  const editor = page.getByRole("group", { name: "CTA Stay" });
  await expect(editor).toBeVisible();

  // The three labels, in order — a CTA Stay reads as the Feed block's panel fields do, on
  // purpose, so an author who has configured one recognises the other.
  await expect(editor.getByLabel(/^Panel title/)).toBeVisible();
  await expect(editor.getByLabel(/^Button label/)).toBeVisible();
  await expect(editor.getByLabel(/^Intro/)).toBeVisible();

  // THE ASSERTION THIS FILE EXISTS FOR. "Replace" must be a Tailor utility link, not a browser
  // button. Measured, not matched on a class name: a className proves nothing here — the whole
  // defect was a class with no rules behind it, so asserting the class would have passed on
  // the broken build. What separates the two is whether anything PAINTED.
  const replace = editor.getByRole("button", { name: "Replace" });
  await expect(replace).toBeVisible();
  const paint = await replace.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      border: cs.borderTopWidth,
      background: cs.backgroundColor,
      fontFamily: cs.fontFamily,
      color: cs.color,
    };
  });
  // A default <button> in Chrome is a bordered, grey-filled control in the system UI face.
  // Every one of these was true on the build John screenshotted.
  expect(paint.border, "the Replace control still has the browser's default border").toBe("0px");
  expect(
    paint.background,
    "the Replace control still has the browser's default fill",
  ).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
  expect(
    paint.fontFamily,
    "the Replace control is in the system UI face, not the editor's utility voice",
  ).toMatch(/Roboto Condensed/i);

  // And the feed name beside it reads as the identifier, in the editor's own voice — the
  // other half of the control row that was rendering as a bare span.
  const name = editor.locator(".tlr-media-block-name");
  await expect(name).toBeVisible();
  const nameWeight = await name.evaluate((el) => getComputedStyle(el).fontWeight);
  expect(Number(nameWeight), "the feed name is not set in a demibold cut").toBeGreaterThan(400);
});
