import { expect, test, type Page } from "@playwright/test";

// ALT-03 — an alteration reaches a primitive (ADR-0079).
//
// EVERY DEFECT IN THE ALTERATIONS RELEASE WAS FOUND BY A REAL INSTANCE AND NONE BY A UNIT TEST,
// and this story's own AC-1.1 says why that matters here specifically: the mount is
// client-side, so a test reading the SSR response would pass against a bare `<div>` and prove
// nothing. Everything below waits for hydration and then measures a RENDERED RESULT.
//
// The fixture page carries four cases in one document (see fixtures.setup.ts) — one that must
// mount and three that must not — so a single cold load exercises the whole failure surface.

const PAGE = "/e2e-primitive-mount";
const DUP_PAGE = "/e2e-primitive-dup";

// THE PAGE HAS A <dialog> THAT IS NOT THE SUBJECT OF THESE SPECS (BACKLOG-0062).
//
// `SiteNav` renders `<dialog id="tlr-nav-panel">` UNCONDITIONALLY on every public page — The
// Unfolding, ADR-0032 — and has since after these specs were written. A bare
// `page.locator("dialog")` was unambiguous then and counts two things now, so every "this page
// has N dialogs" assertion was off by one and the two expecting ZERO could not pass at all.
//
// Fixed HERE, not in the primitive: the nav's dialog is correct, deliberate, and the reason the
// mobile nav has a focus trap and Escape handling for free. The spec was measuring "any
// dialog" while meaning "the mounted primitive". Excluding the nav by its stable id says what
// was always meant, and keeps the count assertions honest — they still fail if the primitive
// mounts twice, which is what AC-2.4 exists to catch.
const primitiveDialogs = (page: Page) =>
  page.locator("dialog:not(#tlr-nav-panel)");

test("ALT-03 AC-1.1: the real SidePanel mounts on a cold public page, closed", async ({
  page,
}) => {
  await page.goto(PAGE);

  // The <dialog> is the primitive itself, not a div we rendered to look like one. Waited for,
  // because the mount happens after hydration by construction.
  const dialog = primitiveDialogs(page);
  await expect(dialog).toHaveCount(1);

  // CLOSED, measured rather than assumed from the absence of a class: a <dialog> that is in
  // the DOM but not in the top layer is display:none, and `open` is the property that decides.
  await expect(dialog).not.toHaveAttribute("open", /.*/);
  expect(await dialog.evaluate((d) => getComputedStyle(d).display)).toBe(
    "none",
  );

  // The panel carries the AUTHORED content, moved out of the mount point.
  await expect(dialog.locator("#alt03-content")).toHaveCount(1);

  // ...and the authored div itself is hidden, so the content is not shown twice.
  const authored = page.locator(
    '[data-tlr-primitive="side-panel"][data-tlr-id="sizing"]',
  );
  expect(await authored.evaluate((el) => getComputedStyle(el).display)).toBe(
    "none",
  );
});

test("ALT-03 AC-2.1: the authored trigger opens it, and its own affordance closes it", async ({
  page,
}) => {
  await page.goto(PAGE);
  const dialog = primitiveDialogs(page);
  await expect(dialog).toHaveCount(1);

  await page.locator("#alt03-trigger").click();

  // Open is a rendered fact: the top layer makes it visible, and the content is now reachable.
  await expect(dialog).toHaveAttribute("open", /.*/);
  await expect(dialog.locator("#alt03-content")).toBeVisible();

  // Closes through the panel's own control — `onClose` is the mount's, never the author's.
  await page.keyboard.press("Escape");
  await expect(dialog).not.toHaveAttribute("open", /.*/);
  await expect(dialog.locator("#alt03-content")).toBeHidden();
});

test("ALT-03 AC-2.3: a trigger naming nothing warns and does not throw", async ({
  page,
}) => {
  const errors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await page.goto(PAGE);
  await expect(primitiveDialogs(page)).toHaveCount(1);

  await page.locator("#alt03-dead").click();

  // Nothing opens...
  await expect(primitiveDialogs(page)).not.toHaveAttribute("open", /.*/);
  // ...the page is still alive — a dead button that took the document with it is worse...
  expect(pageErrors, "the dead trigger threw").toEqual([]);
  // ...and the console names the id, so whoever typed it can find out why (PQ-5).
  expect(errors.join("\n")).toContain("nothing-here");
});

test("ALT-03 AC-3.2: a bad mount shows the AUTHORED content and says why", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.goto(PAGE);
  await expect(primitiveDialogs(page)).toHaveCount(1);

  // Both bad cases stay VISIBLE — never blank. This is the assertion that catches a mount
  // which hid the authored element before deciding it could not mount it.
  await expect(page.locator("#alt03-unknown")).toBeVisible();
  await expect(page.locator("#alt03-badjson")).toBeVisible();

  // ...and each was reported for its own reason. Asserted separately because they fail at
  // different layers and one message would let the other path rot.
  const log = errors.join("\n");
  expect(log, "the unknown primitive was not reported").toContain(
    "side-drawer",
  );
  expect(log, "the malformed JSON was not reported").toContain(
    "not valid JSON",
  );
});

test("ALT-03 AC-1.2: a page with no mount point is untouched", async ({
  page,
}) => {
  // The enhancer is gated on the marker, so an ordinary page must not gain a dialog — and the
  // empty mount host must not acquire children. If this ever fails, every page on every site
  // is paying for a feature it does not use (BP-3).
  await page.goto("/");
  await expect(primitiveDialogs(page)).toHaveCount(0);
  const host = page.locator("[data-tlr-mount-host]");
  if ((await host.count()) > 0) {
    expect(await host.first().evaluate((el) => el.childElementCount)).toBe(0);
  }
});

test("ALT-03 AC-3.3: with JavaScript OFF the authored content is visible", async ({
  browser,
}) => {
  // THE AC THAT DROVE THE WHOLE DESIGN, so it is measured rather than reasoned about.
  //
  // `SidePanel` is a native <dialog> and only showModal() puts it in the top layer, so a
  // server-rendered panel would place the authored content in the document and display none of
  // it. That is why the authored <div> survives untouched into the SSR output and the mount is
  // layered on afterwards. With JS off nothing layers, and the div is just a div with words in
  // it — the guarantee costs nothing because it is the absence of a transform.
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const page = await ctx.newPage();
  try {
    await page.goto(PAGE);

    // Visible, not merely present: `toBeVisible` is the whole point — a <dialog> would be in
    // the DOM here too, and invisible.
    await expect(page.locator("#alt03-content")).toBeVisible();
    await expect(page.locator("#alt03-unknown")).toBeVisible();

    // ...and nothing mounted, because nothing could.
    await expect(primitiveDialogs(page)).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test("ALT-03 AC-2.4: a duplicate id resolves to the FIRST and reports the second", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.goto(DUP_PAGE);

  // One panel mounted, from the FIRST of the two — specified rather than inherited from
  // querySelector, so it cannot change under us.
  const dialog = primitiveDialogs(page);
  await expect(dialog).toHaveCount(1);
  await expect(dialog.locator("#alt03-dup-first")).toHaveCount(1);

  // The second keeps its authored content VISIBLE rather than being hidden behind a panel that
  // will never open for it — and is named, because two panels answering one button is
  // invisible until the wrong one opens.
  await expect(page.locator("#alt03-dup-second")).toBeVisible();
  expect(errors.join("\n")).toContain("duplicate data-tlr-id");

  await page.locator("#alt03-dup-trigger").click();
  await expect(dialog).toHaveAttribute("open", /.*/);
  await expect(dialog.locator("#alt03-dup-first")).toBeVisible();
});
