import { expect, test, type Locator, type Page } from "@playwright/test";

// BACKLOG-0300 / ADR-0105 rule 4's one-action amendment (John, 2026-10-01): a form with one action
// keeps its button at the bottom, after its fields, pinned in view; it FOLLOWS the fields, so a
// short form on a large screen has no gulf between its last field and its button ("weird in large
// screens with huge white space below 'short' form"), and a long one keeps the button on the
// scroller's edge with the fields scrolling behind it.

const label = (text: string) => new RegExp(`^${text}\\*?$`, "i");

async function openNewTag(page: Page): Promise<Locator> {
  await page.goto("/workbench/content/tags");
  await page.getByRole("button", { name: "+Tag" }).click();
  const dialog = page.getByRole("dialog", { name: /new tag/i });
  await expect(dialog).toBeVisible();
  // The panel slides in; measure it where it comes to rest, not mid-flight.
  await dialog.evaluate((d) =>
    Promise.all(d.getAnimations({ subtree: true }).map((a) => a.finished)),
  );
  return dialog;
}

/** The button's gap to the field just above it, and whether it is on top at its centre. */
async function geometry(button: Locator) {
  return button.evaluate((el) => {
    const row = el.closest(".tlr-admin-actions") as HTMLElement;
    const before = row.previousElementSibling as HTMLElement | null;
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(
      r.left + r.width / 2,
      r.top + r.height / 2,
    );
    return {
      gapAbove: before ? r.top - before.getBoundingClientRect().bottom : 0,
      onTop: !!hit && (hit === el || el.contains(hit)),
      inView: r.top >= 0 && r.bottom <= window.innerHeight,
      sticky: getComputedStyle(row).position,
    };
  });
}

test("a short one-action form on a large screen: the button sits right under its fields", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const dialog = await openNewTag(page);
  const g = await geometry(dialog.getByRole("button", { name: /create tag/i }));
  expect(g.sticky).toBe("sticky");
  expect(g.inView).toBe(true);
  expect(
    g.gapAbove,
    "no gulf between the last field and the button",
  ).toBeLessThan(48);
});

test("a one-action form taller than its panel: the button stays pinned in view, and still submits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 380 });
  const dialog = await openNewTag(page);
  const create = dialog.getByRole("button", { name: /create tag/i });
  await expect(create).toBeInViewport();
  // The panel's body, scrolled to its top and to its end: the button is on screen and on top both
  // times (the fields scroll behind it, not over it).
  for (const where of ["top", "end"] as const) {
    await dialog.evaluate((d, where) => {
      for (const el of Array.from(d.querySelectorAll<HTMLElement>("*")))
        if (
          el.scrollHeight > el.clientHeight + 4 &&
          /auto|scroll/.test(getComputedStyle(el).overflowY)
        )
          el.scrollTop = where === "top" ? 0 : el.scrollHeight;
    }, where);
    const g = await geometry(create);
    expect(g.inView, `in view, scrolled to the ${where}`).toBe(true);
    expect(g.onTop, `uncovered, scrolled to the ${where}`).toBe(true);
  }
  const name = `Pinned ${Date.now().toString(36)}`;
  await dialog.getByLabel(label("Name")).fill(name);
  await create.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(name).first()).toBeVisible();
});
