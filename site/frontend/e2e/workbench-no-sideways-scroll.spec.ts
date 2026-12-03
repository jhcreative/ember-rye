import { expect, test } from "@playwright/test";

import { runAxe } from "./axe";
import { measure, settle, walkWorkbench, type Finding } from "./workbench-walk";

// BACKLOG-0268: on a phone, a Workbench table stacks to one column and never scrolls sideways.
//
// John, 2026-09-30, on the Users tab at 390px, where the wide Name column pushed Email
// off-screen: "everything like this should wrap on single column with each element max avail
// width".
//
// At 390×844 this spec walks every Workbench tab and per-page editor it can reach, and on each
// one measures what the browser drew:
//   1. The PAGE never scrolls sideways.
//   2. No table's scroll box scrolls sideways. The declared exceptions (`data-tlr-table-exception`)
//      are the two matrices whose columns ARE the comparison: the crawl matrix and the traffic
//      chart's table form (kind × time).
//   3. On a Table-primitive list (`data-tlr-table`), every visible FIELD of a data row (the lead
//      cell, and every cell captioned by its column) is its row's full width, ±1px. That's
//      "each element max avail width", measured. Action cells (no header: Edit, reorder, delete)
//      are controls, and they share a line.

test.describe("BACKLOG-0268: Workbench tables stack to one column on a phone", () => {
  test.setTimeout(480_000);

  test("at 390px nothing in the Workbench scrolls sideways, and list cells take the full row", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const findings: Finding[] = [];
    let tables = 0;
    const walked = await walkWorkbench(page, async (landed) => {
      tables += await page.locator("table[data-tlr-table]:visible").count();
      findings.push(...(await measure(page, landed)));
    });
    const lines = findings.map((f) => `${f.path}  ${f.what}`);
    console.log(
      `[no-sideways-scroll] walked ${walked}, primitive tables ${tables}\n${lines.join("\n")}`,
    );

    expect(walked, "Workbench paths walked").toBeGreaterThanOrEqual(27);
    expect(tables, "Table-primitive lists measured").toBeGreaterThanOrEqual(5);
    expect(
      lines,
      "things that scroll sideways or don't take the full width at 390px",
    ).toEqual([]);
  });

  // AC-2 + AC-4: on Users, Pages and Tags, each field is the row's width, captioned by its
  // column, and axe finds nothing on the stacked list.
  test("stacked lists caption every field and pass axe", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of [
      "/workbench/users",
      "/workbench/content",
      "/workbench/content/tags",
    ]) {
      await settle(page, path);
      const table = page.locator("table[data-tlr-table]").first();
      await expect(table, `${path}: the list is there`).toBeVisible();
      const captions = await table.evaluate((t) =>
        Array.from(
          t.querySelectorAll<HTMLElement>(
            "tbody tr:first-child td[data-label]",
          ),
        )
          .filter((td) => td.getClientRects().length)
          .map((td) => getComputedStyle(td, "::before").content),
      );
      // A cold instance has no tags: an empty list shows its one message, and there's no row to
      // caption. Users and Pages always have rows (the admin; home), so they carry the check.
      const empty = (await table.locator("td[class*='empty']").count()) > 0;
      if (!empty)
        expect(
          captions.length,
          `${path}: captioned fields in the first row`,
        ).toBeGreaterThan(0);
      for (const c of captions)
        expect(c, `${path}: a caption shows its column's name`).not.toBe(
          "none",
        );
      expect(await measure(page, path)).toEqual([]);
      const { violations } = await runAxe(page, "table[data-tlr-table]");
      expect(
        violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.length}`),
        `${path}: axe on the stacked list`,
      ).toEqual([]);
    }
  });

  // AC-3: the list answers to its own width. At a desktop viewport, a narrow container stacks
  // the same list and a wide one doesn't.
  test("stacking follows the list's width, not the window's", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page, "/workbench/users");
    const stacked = () =>
      page
        .locator("table[data-tlr-table]")
        .first()
        .evaluate((t) => getComputedStyle(t).display === "block");
    expect(await stacked(), "wide list at 1440: a grid").toBe(false);
    await page.addStyleTag({
      content: ".tlr-admin-tabpanel { max-width: 440px; }",
    });
    await expect
      .poll(stacked, { message: "the same list in a 440px container: stacked" })
      .toBe(true);
  });
});
