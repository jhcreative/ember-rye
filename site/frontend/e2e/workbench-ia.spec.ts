import { expect, test, type Page } from "@playwright/test";

// ADR-0105 — the Workbench IA, in a real browser: Content · Site · Users · Audience, every
// section row at most five options in a header that stays put, the Content lists as Tables with
// thumbnails, and the addresses that moved still land somewhere true.
//
// The unit test (app/lib/workbench-nav.test.ts) counts the rows from data; this counts what the
// browser actually draws, on every screen that has a row, so a row composed at render time (the
// Audience links carry the query along) is counted as the reader sees it.

const ROWS = /^(Editor|Content|Site|Audience|Image) sections$/;

async function navCounts(page: Page): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const nav of await page.getByRole("navigation").all()) {
    const name = (await nav.getAttribute("aria-label")) ?? "";
    if (ROWS.test(name)) counts[name] = await nav.getByRole("link").count();
  }
  return counts;
}

test("/workbench lands on Content → Pages, and the bar reads Content · Site · Users · Audience", async ({
  page,
}) => {
  await page.goto("/workbench");
  await expect(page).toHaveURL(/\/workbench\/content$/);
  const bar = page.getByRole("navigation", { name: "Editor sections" });
  expect(await bar.getByRole("link").allInnerTexts()).toEqual(["Content", "Site", "Users", "Audience"]);
  await expect(bar.getByRole("link", { name: "Content" })).toHaveAttribute("aria-current", "page");
  const row = page.getByRole("navigation", { name: "Content sections" });
  expect(await row.getByRole("link").allInnerTexts()).toEqual([
    "Pages",
    "Feeds",
    "Galleries",
    "Documents",
    "Tags",
  ]);
  await expect(row.getByRole("link", { name: "Pages" })).toHaveAttribute("aria-current", "page");
});

test("no menu offers more than five, on every screen that has one — and it counted some", async ({
  page,
}) => {
  let walked = 0;
  for (const path of [
    "/workbench/content",
    "/workbench/content/feeds",
    "/workbench/content/galleries",
    "/workbench/content/documents",
    "/workbench/content/tags",
    "/workbench/site/brand",
    "/workbench/site/contact",
    "/workbench/site/fine-print",
    "/workbench/site/export",
    "/workbench/users",
    "/workbench/audience/settings",
    "/workbench/about/media",
    // The module pillars' bars (BACKLOG-0283a): with Page moved to the header, Shop reads
    // Sellables · Coupons · Shipping & Tax · Orders · Analytics, five, and Blog reads its own.
    "/workbench/shop/module",
    "/workbench/blog/module",
  ]) {
    await page.goto(path);
    await expect(
      page
        .getByRole("navigation", { name: "Editor sections" })
        .or(page.getByRole("navigation", { name: "Page sections" }))
        .first(),
    ).toBeVisible();
    const counts = await navCounts(page);
    for (const [name, n] of Object.entries(counts)) {
      expect(n, `${path}: "${name}" offers ${n}`).toBeLessThanOrEqual(5);
      walked++;
    }
  }
  expect(walked, "the rows the walk counted").toBeGreaterThanOrEqual(20);
});

test("Site lands on Brand and offers Brand · Contact · Fine Print · Export", async ({ page }) => {
  await page.goto("/workbench/site");
  await expect(page).toHaveURL(/\/workbench\/site\/brand$/);
  const row = page.getByRole("navigation", { name: "Site sections" });
  expect(await row.getByRole("link").allInnerTexts()).toEqual(["Brand", "Contact", "Fine Print", "Export"]);
});

test("Audience → Settings holds the former Site → Audience fields", async ({ page }) => {
  await page.goto("/workbench/audience/settings");
  const row = page.getByRole("navigation", { name: "Audience sections" });
  expect(await row.getByRole("link").allInnerTexts()).toEqual([
    "Traffic",
    "Crawlers",
    "Not found",
    "Statements",
    "Settings",
  ]);
  await expect(row.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Analytics" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Social" })).toBeVisible();
  await expect(page.getByLabel("Google Analytics measurement ID")).toBeVisible();
  // Email (a module's column, when one is installed) · Social · Analytics — John, 2026-09-30: "on
  // audience/settings, put social second and analytics third". Read in the order the columns
  // paint, left to right.
  const heads = await page.locator(".tlr-config-grid--audience h2").evaluateAll((hs) =>
    hs
      .map((h) => ({ text: (h.textContent ?? "").trim(), left: h.getBoundingClientRect().left }))
      .sort((a, b) => a.left - b.left)
      .map((h) => h.text),
  );
  expect(heads.filter((h) => h === "Social" || h === "Analytics")).toEqual(["Social", "Analytics"]);
  if (heads.includes("Email")) expect(heads.slice(0, 3)).toEqual(["Email", "Social", "Analytics"]);
});

test("every Content list is a Table like its siblings, Pages and Documents led by a thumbnail", async ({
  page,
}) => {
  for (const [path, add] of [
    ["/workbench/content", "+Page"],
    ["/workbench/content/feeds", "+Feed"],
    ["/workbench/content/galleries", "+Gallery"],
    ["/workbench/content/documents", "+Document"],
    ["/workbench/content/tags", "+Tag"],
  ] as const) {
    await page.goto(path);
    const panel = page.locator(".tlr-admin-tabpanel");
    await expect(panel.getByRole("table"), path).toHaveCount(1);
    await expect(panel.getByRole("button", { name: add }), path).toBeVisible();
    await expect(panel.getByPlaceholder("Search…"), path).toBeVisible();
    await expect(panel.locator('p[aria-live="polite"]').first(), `${path} count`).toBeVisible();
  }
  // Every page row leads with its cover frame (an image when the card chain finds one).
  await page.goto("/workbench/content");
  const pageRows = page.locator(".tlr-admin-tabpanel tbody tr:has(.tlr-page-title)");
  expect(await pageRows.count()).toBeGreaterThan(0);
  await expect(pageRows.locator(".tlr-list-thumb")).toHaveCount(await pageRows.count());
});

test("the section row stays in the header while the view scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  await page.goto("/workbench/audience/settings");
  const row = page.getByRole("navigation", { name: "Audience sections" });
  const before = await row.boundingBox();
  await page.locator(".tlr-admin-tabpanel").evaluate((el) => el.scrollBy(0, 2000));
  await page.mouse.wheel(0, 2000);
  const after = await row.boundingBox();
  expect(before && after, "the row is on screen").toBeTruthy();
  expect(after!.y).toBeGreaterThanOrEqual(0);
  expect(after!.y).toBeLessThanOrEqual(before!.y + 1);
  await expect(row).toBeInViewport();
});

// ADR-0105 canon, 2026-09-30 (John: "put the 7 day filters after title horizontal flex align start
// and keep that pinned to top on scroll as now with just filter"). On every view with a period
// switch: the switch sits right after the title on the title's row, top-aligned; scrolled, the
// title goes and the switch stays, directly under the section row.
// ADR-0105 rule 1 said only the switch pins and the title scrolls away; rule 6 (John, 2026-10-01:
// "never let wayfinding (titles) and actions (buttons) scroll out of sight") supersedes that, so
// the title pins beside the switch.
// John, 2026-10-02: the Audience tabs carry no visible title ("get rid of title text altogether and
// condense vertically") — the pinned tab names the view. The period switch LEADS the view's bar,
// and the bar pins directly under the section row (ADR-0105 rule 6: actions stay in sight).
test("the period switch leads the bar, the title is for the outline only, and the bar pins", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  for (const [path, title] of [
    ["/workbench/audience", "Traffic"],
    ["/workbench/audience/not-found", "Not found"],
  ] as const) {
    await page.goto(path);
    const h1 = page.getByRole("heading", { level: 1, name: title });
    const nav = page.getByRole("navigation", { name: "Traffic period" });
    await expect(h1, `${path}: the heading is still in the outline`).toHaveCount(1);
    const t = (await h1.boundingBox())!;
    expect(t.width * t.height, `${path}: …and not shown`).toBeLessThanOrEqual(1);
    const f = (await nav.boundingBox())!;
    const panel = (await page.locator(".tlr-admin-tabpanel").last().boundingBox())!;
    expect(f.x - panel.x, `${path}: the switch leads, at the panel's gutter`).toBeLessThan(48);

    // The pin is tested whatever the data (PR #240): an inert spacer (aria-hidden, test-only) at
    // the end of the box the bar sticks within gives the view room to scroll.
    await nav.evaluate((el) => {
      let sticky: HTMLElement | null = el as HTMLElement;
      while (sticky && getComputedStyle(sticky).position !== "sticky") sticky = sticky.parentElement;
      const host = (sticky ?? (el as HTMLElement)).parentElement as HTMLElement;
      const spacer = document.createElement("div");
      spacer.setAttribute("aria-hidden", "true");
      spacer.style.cssText = "height: 2000px; flex: none";
      host.append(spacer);
    });
    await page
      .locator(".tlr-admin-tabpanel")
      .last()
      .evaluate((el) => el.scrollBy(0, 1200));
    const row = (await page.getByRole("navigation", { name: "Audience sections" }).boundingBox())!;
    await expect(nav, `${path}: the switch stays in sight`).toBeInViewport();
    const pinned = (await nav.boundingBox())!;
    expect(pinned.y, `${path}: pinned under the section row`).toBeGreaterThanOrEqual(row.y + row.height - 1);
    expect(pinned.y - (row.y + row.height), `${path}: …directly under it`).toBeLessThanOrEqual(16);
  }
});

test("the addresses that moved still land (bookmarks, docs, emails)", async ({ page }) => {
  for (const [from, to] of [
    ["/workbench/site-feeds", /\/workbench\/content\/feeds$/],
    ["/workbench/site-galleries", /\/workbench\/content\/galleries$/],
    ["/workbench/site-documents", /\/workbench\/content\/documents$/],
    ["/workbench/tags", /\/workbench\/content\/tags$/],
    ["/workbench/analytics?period=30d", /\/workbench\/audience\?period=30d$/],
    ["/workbench/analytics?period=statements", /\/workbench\/audience\/statements$/],
  ] as const) {
    const res = await page.request.get(from, { maxRedirects: 0 });
    expect(res.status(), from).toBe(301);
    await page.goto(from);
    await expect(page, from).toHaveURL(to);
  }
});
