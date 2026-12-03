/**
 * BACKLOG-0449 AC-4 — the Posts console, scrolled to its end, ends at the pager at both widths.
 *
 * RSB, 2026-10-22: 75 posts, and the frame scrolled on into empty grey below the pager. Seeds 30
 * posts so the list is longer than the frame, then scrolls every frame to its end at 1440×900 and
 * 390×844: no frame scrolls past its content (scroll-end.ts), and the pager (or the last row) sits
 * at the panel's bottom, less the panel's padding and its own margin. Hermetic: this run's posts,
 * deleted after.
 */
import { expect, test } from "@playwright/test";

import { expectStopsAtContent } from "./scroll-end";

const STAMP = Date.now().toString(36).slice(-6);
const seeded: string[] = [];

test.beforeAll(async ({ request }) => {
  for (let i = 0; i < 30; i++) {
    const slug = `console-end-${STAMP}-${String(i).padStart(2, "0")}`;
    const res = await request.post("/api/pages", {
      data: {
        slug,
        title: `Console end ${i}`,
        html: "",
        js: "",
        scss: "",
        nav_area: "header",
        parent_slug: "blog",
        under_module_pillar: true,
      },
    });
    expect(res.ok(), `create ${slug} → ${res.status()}`).toBeTruthy();
    seeded.push(slug);
  }
});

test.afterAll(async ({ request }) => {
  for (const slug of seeded) await request.delete(`/api/pages/blog/${slug}`);
});

test("AC-4: the Blog console, scrolled to its end, ends at the pager at both widths", async ({
  page,
}) => {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/workbench/blog/module");
    await expect(
      page.locator("table.tlr-admin-table tbody tr:not([aria-hidden])").first(),
    ).toBeVisible();
    await expectStopsAtContent(page, `/workbench/blog/module at ${width}`);
    // And the end state reads as finished: scroll every frame to its end; the last thing in the
    // panel (the pager, or the last row) sits at the panel's bottom, give or take its padding.
    const gap = await page.evaluate(() => {
      const panel = document.querySelector<HTMLElement>(".tlr-admin-tabpanel")!;
      const scroller =
        document.querySelector("[data-tlr-table]")!.parentElement!;
      scroller.scrollTop = scroller.scrollHeight;
      panel.scrollTop = panel.scrollHeight;
      const end =
        document.querySelector("nav[aria-label='Pagination']") ??
        [
          ...document.querySelectorAll(
            "table.tlr-admin-table tbody tr:not([aria-hidden])",
          ),
        ].pop()!;
      // The panel's padding and the end element's own bottom margin (the pager's 2rem) are the
      // designed air above the footer seam, not a void.
      const pad = parseFloat(getComputedStyle(panel).paddingBottom) || 0;
      const margin = parseFloat(getComputedStyle(end).marginBottom) || 0;
      return (
        panel.getBoundingClientRect().bottom -
        end.getBoundingClientRect().bottom -
        pad -
        margin
      );
    });
    expect(
      Math.abs(gap),
      `no empty band under the console at ${width}`,
    ).toBeLessThanOrEqual(2);
  }
});
