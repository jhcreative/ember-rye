import { expect, test } from "@playwright/test";

// BACKLOG-0364 (John, 2026-10-05, Audience → Crawlers mid-scroll): "and fix this on scroll.
// 1. should retain padding above toggle 2. should not see text scroll up behind/above table".
//
// What pins under the Audience tabs is one stack: the tabs row, the view's bar (the AI toggle,
// Gap analysis), then the matrix's column header. Scrolled, that stack must be ONE opaque band:
//   (a) the bar keeps the room above its controls that it has at rest (the tab gap), and
//   (b) between the tabs row's bottom and the header's bottom, nothing from the table body shows:
//       every point there hits the tabs row, the bar or the header, never a <tbody> descendant.
// Probed with elementFromPoint, at desktop and on a phone, where the bar wraps to two lines.
//
// The rows are whatever pages the instance publishes (the fixtures project gives more than a
// short viewport holds); the test fails with the reason if the view can't scroll.

// Narrowed to search, the bar carries a state line ("Showing search engines only."). At desktop
// widths it fits beside the controls (measured: 56.4px at 1280 down to 600, narrowed or not), so
// that case guards the band in the narrowed state; on a phone it wraps, the bar grows a line
// (85.2px), and only the bar's MEASURED height keeps the header out from under it — with the
// measurement stubbed, the phone cases fail (Cesar's cold review).
const SIZES = [
  { name: "desktop", width: 1280, height: 600, query: "period=7d" },
  { name: "desktop, narrowed to search", width: 1280, height: 600, query: "period=7d&class=search" },
  { name: "phone", width: 390, height: 600, query: "period=7d" },
  { name: "phone, narrowed to search", width: 390, height: 600, query: "period=7d&class=search" },
] as const;

test.use({ video: "on" });

for (const size of SIZES) {
  test(`${size.name}: the stuck tabs → bar → header stack keeps its padding and shows no row through it (0364)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto(`/workbench/audience/crawlers?${size.query}`);
    await expect(page.getByRole("heading", { level: 1, name: "Crawlers" })).toBeAttached();
    const m = page.getByRole("region", { name: /Who can find each page/ });
    await expect(m.getByRole("table")).toBeVisible();

    // Scoped to the map's own region (found by role), never the first section on the page.
    const geometry = () =>
      m.evaluate((section) => {
        const box = (el: Element | null | undefined) => {
          const r = el?.getBoundingClientRect();
          return r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right } : null;
        };
        const heads = [...section.querySelectorAll("thead th")].filter(
          (th) => getComputedStyle(th).display !== "none",
        );
        return {
          tabs: box(document.querySelector(".tlr-site-tabs-bar")),
          bar: box(section.querySelector("[role='radiogroup']")?.parentElement),
          controls: box(section.querySelector("[role='radiogroup']")),
          head: {
            top: Math.min(...heads.map((th) => th.getBoundingClientRect().top)),
            bottom: Math.max(...heads.map((th) => th.getBoundingClientRect().bottom)),
          },
          table: box(section.querySelector("table")),
          scrollTop: document.querySelector(".tlr-admin-tabpanel")?.scrollTop ?? -1,
        };
      });

    const rest = await geometry();
    expect(rest.tabs && rest.bar && rest.controls && rest.table, "the tabs row, the bar and the table").toBeTruthy();
    const restGap = rest.controls!.top - rest.tabs!.bottom;
    expect(restGap, "the room above the controls at rest (the tab gap)").toBeGreaterThan(4);

    await page.evaluate(() => {
      document.querySelector(".tlr-admin-tabpanel")!.scrollTop = 400;
    });
    // Settled when the bar has pinned to the tabs row's bottom (no fixed sleep).
    await expect
      .poll(async () => {
        const g = await geometry();
        return Math.abs(g.bar!.top - g.tabs!.bottom) < 1;
      }, { message: "the bar pins flush to the tabs row" })
      .toBe(true);
    const stuck = await geometry();
    expect(stuck.scrollTop, "the view scrolls (the instance publishes more rows than 600px holds)").toBeGreaterThanOrEqual(300);
    // The bar really is stuck under the tabs row, and the header under the bar.
    expect(Math.abs(stuck.bar!.top - stuck.tabs!.bottom), "the bar pins flush to the tabs row").toBeLessThan(1);
    // (a) the stuck bar keeps its resting padding above the controls.
    // Soft, so one run reports all three findings (padding, header, body showing through).
    expect.soft(stuck.controls!.top - stuck.tabs!.bottom, "padding above the controls, stuck vs at rest").toBeCloseTo(
      restGap,
      0,
    );
    // The header is not tucked under the bar (it reads in full).
    expect.soft(stuck.head.top, "the column header starts at or below the bar's bottom").toBeGreaterThanOrEqual(
      stuck.bar!.bottom - 0.5,
    );

    // (b) nothing from the body shows anywhere in the band.
    const leaks = await page.evaluate(
      ({ top, bottom, left, right }) => {
        const out: string[] = [];
        for (let y = Math.ceil(top) + 0.5; y < bottom - 0.5; y += 2) {
          for (let x = Math.ceil(left) + 1; x < right - 1; x += 8) {
            const el = document.elementFromPoint(x, y);
            if (el?.closest("tbody")) out.push(`(${x},${y}) ${el.tagName} "${(el.textContent ?? "").trim().slice(0, 30)}"`);
          }
        }
        return out;
      },
      {
        top: stuck.tabs!.bottom,
        bottom: stuck.head.bottom,
        left: stuck.table!.left,
        right: Math.min(stuck.table!.right, size.width),
      },
    );
    expect(leaks.slice(0, 8), `${leaks.length} body points show through the band`).toEqual([]);
  });
}
