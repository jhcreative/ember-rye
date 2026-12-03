import {
  expect,
  test,
  type Browser,
  type Page,
  type PlaywrightWorkerArgs,
  type TestInfo,
} from "@playwright/test";

import { runAxe } from "./axe";
import { CHART_OFF, TRAFFIC_TABLE_ONLY } from "./traffic-view";

// BACKLOG-0265 S6 — the motion pass and the accessibility audit over the whole Traffic Ledger
// (Jony §7 and §8, PQ-6: WCAG 2.1 AA, and accessibility bugs are P1). S3, S4 and S5 each carry
// their own feature specs; this file is the audit that walks all of them at once, the way a
// keyboard user, a screen-reader user, a phone and a Windows High Contrast screen meet them.
//
// NO page.route MOCKING (the reason workbench-analytics.spec.ts gives): the data arrives through
// route LOADERS on the SSR server. Every assertion is about STRUCTURE and BEHAVIOUR that holds for
// any data.
//
// AN EMPTY LEDGER IS THE DEFAULT (John, PR #240: "tests should accommodate empty state" and "we
// don't want seed data to ship to prod ever"). The default Tier 3 runs a cold instance with no
// traffic log, so every test here must hold on it: the views render their honest empty state and
// are still audited — axe, keyboard, reflow, forced colors. What needs recorded traffic (a
// page-shaped 404 to redirect, a closed month, a line that moves, the map's day counts) lives in
// `workbench-analytics.ledger-data.spec.ts`, which runs only in the opt-in `chromium-ledger-data`
// project on a seeded disposable instance — absent from the default run, never skipped inside it.
//
// AXE AT ZERO, NOT "NO SERIOUS". The shared helper hard-fails on serious/critical only; done-
// criterion 6 says axe finds ZERO violations, so this file asserts the whole WCAG 2.1 A/AA list is
// empty, minor and moderate included.

const PANEL = ".tlr-admin-tabpanel";
const HERO = "What reached your site · Source: server log";
const MATRIX = /Who can find each page/;
const LEDGER = /Pages that weren.t there/;

// Each view is its own Audience tab since ADR-0105; the query (window, class, AI view) is the
// same one the single page carried. The audit walks every tab the one page used to hold.
const TRAFFIC = "";
const CRAWLERS = "/crawlers";
const NOT_FOUND = "/not-found";
const STATEMENTS = "/statements";
const SETTINGS = "/settings";
async function open(page: Page, query = "period=7d", tab = TRAFFIC) {
  await page.goto(`/workbench/audience${tab}${query ? `?${query}` : ""}`);
  // Every Audience tab has a heading of its own (Settings' are its three column heads).
  await expect(page.locator(PANEL).getByRole("heading").first()).toBeVisible();
}
const hero = (page: Page) => page.getByRole("region", { name: HERO });
const rows = (page: Page) => hero(page).locator("button[aria-pressed]");
const matrix = (page: Page) => page.getByRole("region", { name: MATRIX });
const ledger = (page: Page) => page.getByRole("region", { name: LEDGER });

async function axeZero(page: Page, state: string, region = PANEL) {
  const { violations } = await runAxe(page, region);
  const lines = violations.map(
    (v) =>
      `  • [${v.impact}] ${v.id} — ${v.help}\n    at: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
  expect(violations, `axe, ${state}:\n${lines.join("\n")}`).toEqual([]);
}

/** A context with a media feature pinned (reduced motion, forced colors). */
async function contextWith(
  browser: Browser,
  testInfo: TestInfo,
  opts: { reducedMotion?: "reduce" | "no-preference"; forcedColors?: "active" | "none" },
) {
  return browser.newContext({
    storageState: testInfo.project.use.storageState,
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 1280, height: 900 },
    ...opts,
  });
}

/** What the focused element shows: an outline that isn't transparent, or an inset ring. */
async function focusIndicator(page: Page) {
  return page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body) return { where: "body", visible: false, name: "" };
    const cs = getComputedStyle(a);
    const outline =
      cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0 && cs.outlineColor !== "rgba(0, 0, 0, 0)";
    const ring = cs.boxShadow !== "none";
    const name = (a.getAttribute("aria-label") ?? a.textContent ?? "").trim().slice(0, 60);
    return { where: a.closest(".tlr-admin-tabpanel") ? "panel" : "chrome", visible: outline || ring, name };
  });
}

// ---- The rows the map needs, made here -------------------------------------------------------
//
// The map lists PUBLISHED pages (crawl_matrix's rows), 25 to a desktop page and 10 to a phone
// (D-30). "Show all" and "Show 10 more" need more than 25, and the ledger-data spec reads a row
// fetched days apart. Neither is a property of a cold instance: SEED=0 publishes a
// handful, and the Tier 3 run of 2026-09-29 counted whatever the specs before this one had
// happened to publish (11–25; "Show all" failed with 0 buttons). So this file publishes its own:
//
//   · twenty-five private set-list pages (Ember & Rye's archive; the fixture's content rule), so
//     the map has more than 25 rows whatever else exists;
//   · /summer-sessions, the page tools/traffic-fixture/make_series.py seeds as one the crawlers
//     stopped visiting (Bing 2 days before the seed's end, Google 8). Its fetches are in the log
//     from the start; publishing it is what gives them a row.
//
// Why not append crawler lines instead, the way the integration spec writes its live-hour line:
// ingest groups the log by a RUNNING MAXIMUM of the hour (core/traffic/ingest.py), so a line
// stamped 12 days ago appended today is counted in the current hour. A past fetch can only come
// from the seed, in log order.
//
// Deleted afterwards (afterAll): nothing after this file sees the rows, and a re-run adopts
// whatever a crashed run left.

const STALE = { slug: "summer-sessions", title: "Summer Sessions" };
const SET_LISTS = Array.from({ length: 25 }, (_, i) => ({
  slug: `e2e-set-list-${String(i + 1).padStart(2, "0")}`,
  title: `Set List No. ${i + 1}`,
}));
const MAP_PAGES = [STALE, ...SET_LISTS];

async function editorApi(playwright: PlaywrightWorkerArgs["playwright"], testInfo: TestInfo) {
  return playwright.request.newContext({
    baseURL: testInfo.project.use.baseURL,
    storageState: testInfo.project.use.storageState,
  });
}

test.beforeAll(async ({ playwright }, testInfo) => {
  const api = await editorApi(playwright, testInfo);
  try {
    for (const { slug, title } of MAP_PAGES) {
      if ((await api.get(`/api/pages/${slug}?preview=1`)).status() === 404) {
        const created = await api.post("/api/pages", {
          data: { slug, title, html: "", js: "", scss: "", nav_area: "private" },
        });
        expect(created.ok(), `create ${slug} (${created.status()}): ${await created.text()}`).toBe(true);
      }
      const published = await api.put(`/api/pages/${slug}`, {
        data: { title, status: "published", html: "", js: "", scss: "" },
      });
      expect(published.status(), `publish ${slug}: ${await published.text()}`).toBe(200);
    }
  } finally {
    await api.dispose();
  }
});

test.afterAll(async ({ playwright }, testInfo) => {
  const api = await editorApi(playwright, testInfo);
  try {
    for (const { slug } of MAP_PAGES) {
      const gone = await api.delete(`/api/pages/${slug}`);
      expect([204, 404], `delete ${slug}: ${await gone.text()}`).toContain(gone.status());
    }
  } finally {
    await api.dispose();
  }
});

test.use({ video: "on" });

// ---- 1. Axe, every state ----------------------------------------------------------------------

test("axe: zero WCAG 2.1 A/AA violations on every view state of the Audience tabs", async ({ page }) => {
  for (const [tab, q] of [
    [TRAFFIC, "period=today"],
    [TRAFFIC, "period=7d"],
    [TRAFFIC, "period=30d"],
    [TRAFFIC, "period=7d&class=search"],
    [TRAFFIC, "period=7d&class=ai_answer"],
    [CRAWLERS, "period=7d&class=search"],
    [CRAWLERS, "period=30d&ai=training"],
    [NOT_FOUND, "period=7d"],
    [NOT_FOUND, "period=30d&class=broken"],
    [SETTINGS, ""],
  ] as const) {
    await open(page, q, tab);
    await axeZero(page, `${tab || "/"} ${q}`);
  }
  // The traffic table is the only view (TABLE_ONLY); the loop above audited it on every period.
  await open(page);
  const explorer = page.getByRole("dialog", { name: "Every request" });
  await page.getByRole("button", { name: "Request explorer" }).click();
  await expect(explorer.getByRole("table")).toBeVisible();
  await axeZero(page, "the request explorer open");
  // The matrix is text only (0363): the loop above audited it as it is.
  // The Add a redirect panel opens from a page-shaped 404 row, which only recorded traffic has:
  // it is audited in the ledger-data spec.
});

test("axe: zero violations on the statements list and a statement's honest failures", async ({
  page,
}) => {
  // On the empty ledger the list is its empty state ("No closed months yet…"); a closed month's
  // statement is audited in the ledger-data spec.
  await open(page, "", STATEMENTS);
  await axeZero(page, "statements list");
  for (const path of ["2026-13", new Date().toISOString().slice(0, 7)]) {
    await page.goto(`/workbench/audience/statements/${path}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await axeZero(page, `statement ${path}`);
  }
});

test("axe: zero violations on a phone (390px) and at 200% zoom (640 CSS px)", async ({
  browser,
}, testInfo) => {
  for (const width of [390, 640]) {
    const ctx = await browser.newContext({
      storageState: testInfo.project.use.storageState,
      baseURL: testInfo.project.use.baseURL,
      viewport: { width, height: 844 },
    });
    const page = await ctx.newPage();
    try {
      for (const [tab, q] of [
        [TRAFFIC, "period=today"],
        [CRAWLERS, "period=30d&class=search"],
        [NOT_FOUND, "period=7d"],
        [STATEMENTS, ""],
      ] as const) {
        await open(page, q, tab);
        await axeZero(page, `${width}px ${tab || "/"} ${q}`);
      }
    } finally {
      await ctx.close();
    }
  }
});

// ---- 2. Keyboard only ------------------------------------------------------------------------

/** Tab from `start` through the panel, asserting a visible focus in reading order at each stop. */
async function walk(page: Page, start: ReturnType<Page["getByRole"]>): Promise<string[]> {
  await start.focus();
  const names: string[] = [];
  let previous: string | null = null;
  for (let i = 0; i < 80; i++) {
    const f = await focusIndicator(page);
    if (f.where !== "panel") break;
    expect(f.visible, `a visible focus indicator on "${f.name}"`).toBe(true);
    // Reading order: each stop comes after the previous one in the document.
    const after: { id: string; ok: boolean } = await page.evaluate((prevId: string | null) => {
      const a = document.activeElement as HTMLElement;
      const id = `tlr-s6-${Math.random().toString(36).slice(2)}`;
      a.dataset.s6 = id;
      if (!prevId) return { id, ok: true };
      const prev = document.querySelector(`[data-s6="${prevId}"]`);
      return { id, ok: !prev || !!(prev.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) };
    }, previous);
    expect(after.ok, `"${f.name}" comes after the previous stop`).toBe(true);
    previous = after.id;
    names.push(f.name);
    await page.keyboard.press("Tab");
  }
  return names;
}

test("keyboard only: Tab reaches every control in reading order, each with a visible focus", async ({
  page,
}) => {
  const period = (p: Page) =>
    p.getByRole("navigation", { name: "Traffic period" }).getByRole("link", { name: "Today" });
  const row = (p: Page, name: string) =>
    p.getByRole("navigation", { name: "Audience sections" }).getByRole("link", { name });

  await open(page);
  const traffic = await walk(page, period(page));
  const trafficStops = TRAFFIC_TABLE_ONLY
    ? ["Today", "Request explorer", "Requests by kind, as a table"]
    : [
        "Today",
        "Request explorer",
        "Show as table",
        "Pages people read,",
        "Couldn't be sorted,",
      ];
  for (const expected of trafficStops) {
    expect(traffic.join(" | "), `the Traffic walk reaches "${expected}"`).toContain(expected);
  }
  // Twelve row buttons, one stop each (no roving tabindex, §8.2) — none while the table is the view.
  expect(traffic.filter((n) => /requests?,|no count yet/.test(n))).toHaveLength(
    TRAFFIC_TABLE_ONLY ? 0 : 12,
  );

  await open(page, "period=7d", CRAWLERS);
  const crawlers = (await walk(page, row(page, "Crawlers"))).join(" | ");
  for (const expected of ["Answer fetches", "Gap analysis"]) {
    expect(crawlers, `the Crawlers walk reaches "${expected}"`).toContain(expected);
  }

  // The Not found walk: the period switch, in order, with a visible focus. Its "Add redirect"
  // stop exists only on a recorded page-shaped 404 — walked in the ledger-data spec.
  await open(page, "period=7d", NOT_FOUND);
  const notFound = (await walk(page, period(page))).join(" | ");
  for (const expected of ["Today", "7 days", "30 days"]) {
    expect(notFound, `the Not found walk reaches "${expected}"`).toContain(expected);
  }
});

test("keyboard only: the period switch keeps focus where the reader is", async ({ page }) => {
  await open(page);
  const nav = page.getByRole("navigation", { name: "Traffic period" });
  await nav.getByRole("link", { name: "30 days" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/period=30d/);
  await expect(nav.getByRole("link", { name: "30 days" })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "30 days" })).toBeFocused();

});

// The row filter lives on the chart's rows: its own test, fixme while the table is the only view
// (Cesar DOD-3: a half that returned early reported a pass for checks that never ran).
test("keyboard only: a row filter keeps focus on the row it pressed and cleared", async ({ page }) => {
  test.fixme(TRAFFIC_TABLE_ONLY, CHART_OFF); // BACKLOG-0214 reason: the Traffic chart is off for now
  await open(page, "period=30d");
  const row = rows(page).filter({ hasText: "Search engines" });
  await row.focus();
  await page.keyboard.press("Space");
  await expect(row).toHaveAttribute("aria-pressed", "true");
  await expect(row).toBeFocused();
  // "Clear filter" removes itself; focus goes back to the row it cleared, never to <body>.
  await hero(page).getByRole("button", { name: "Clear filter" }).focus();
  await page.keyboard.press("Enter");
  await expect(row).toHaveAttribute("aria-pressed", "false");
  await expect(row).toBeFocused();
});

test("keyboard only: 'Show all' lands focus on what it revealed, and Gap analysis opens its panel", async ({
  page,
}) => {
  await open(page, "period=7d", CRAWLERS);
  const m = matrix(page);
  // The gaps moved off the page into a side panel (John, 2026-10-02): every gap is listed there,
  // so there is no "and N more gaps" to reveal. The link opens it, the panel closes on Escape.
  await page.getByRole("button", { name: "Gap analysis" }).click();
  const panel = page.getByRole("dialog", { name: "Gap analysis" });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("list", { name: "Key" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  const all = m.getByRole("button", { name: /^Show (all \d+ pages|\d+ more)$/ });
  expect(await all.count(), "the map has more than 25 rows (this file publishes 26 pages)").toBeGreaterThan(
    0,
  );
  const shownBefore = await m.locator("tbody tr").count();
  await all.focus();
  await page.keyboard.press("Enter");
  const focusedRow = await page.evaluate(() => {
    const a = document.activeElement;
    const tr = a?.closest("tr");
    return tr ? Array.from(tr.parentElement?.children ?? []).indexOf(tr) : -1;
  });
  expect(focusedRow, "focus lands on the first newly shown page").toBe(shownBefore);
});

// ---- 3. ARIA ------------------------------------------------------------------------------------

test("aria: the chart's rows are pressed buttons, each described", async ({ page }) => {
  test.fixme(TRAFFIC_TABLE_ONLY, CHART_OFF); // BACKLOG-0214 reason: the Traffic chart is off for now
  await open(page, "period=30d");
  const described = await rows(page).evaluateAll((els) =>
    els.map((el) => {
      const id = el.getAttribute("aria-describedby") ?? "";
      return {
        pressed: el.getAttribute("aria-pressed"),
        label: el.getAttribute("aria-label") ?? "",
        desc: document.getElementById(id)?.textContent?.trim() ?? "",
      };
    }),
  );
  expect(described).toHaveLength(12);
  for (const d of described) {
    expect(d.pressed).toBe("false");
    expect(d.label).toMatch(/\.$/);
    expect(d.desc, d.label).toMatch(/Press to filter the views below\./);
  }
});

test("aria: text in every matrix cell, and no live chatter on load", async ({
  page,
}) => {
  await open(page, "period=30d");
  // Live regions start silent: nothing is announced just because the page loaded.
  const silent = async () =>
    page
      .locator(`${PANEL} [aria-live]`)
      .evaluateAll((els) => els.map((el) => el.textContent?.trim() ?? "").filter(Boolean));
  expect(await silent()).toEqual([]);
  await open(page, "period=30d", CRAWLERS);
  const empty = await matrix(page)
    .locator("tbody td")
    .evaluateAll((tds) => tds.filter((td) => !td.textContent?.trim()).length);
  expect(empty, "every matrix cell carries words (D-54)").toBe(0);
  await expect(matrix(page).locator("[role='grid']")).toHaveCount(0);
  expect(await silent()).toEqual([]);
});

// ---- 4. Motion ----------------------------------------------------------------------------------

test("motion: the durations are tokens, the live dot breathes three times, and print is still", async ({
  page,
}) => {
  await open(page, "period=today");
  const tokens = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return ["--tlr-motion-fast", "--tlr-motion-base", "--tlr-motion-reveal"].map((p) =>
      cs.getPropertyValue(p).trim(),
    );
  });
  for (const t of tokens) expect(t).toMatch(/^(\d*\.)?\d+m?s$/);
  const breathing = await hero(page)
    .locator("[class*='_live_']")
    .evaluateAll((els) =>
      els.map((el) => {
        const a = el
          .getAnimations()
          // The house Trend's breath since BACKLOG-0284 (was tlr-traffic-breathe): same three.
          .find((x) => (x as CSSAnimation).animationName.includes("tlr-trend-breathe"));
        const t = a?.effect?.getComputedTiming();
        return t ? { iterations: t.iterations, duration: Number(t.duration) } : null;
      }),
    );
  const reveal = parseFloat(tokens[2]) * (tokens[2].endsWith("ms") ? 1 : 1000);
  for (const b of breathing) {
    expect(b?.iterations, "three breaths, then still (WCAG 2.2.2)").toBe(3);
    expect(b?.duration).toBeCloseTo(reveal * 5, 0);
  }
  await page.emulateMedia({ media: "print" });
  const moving = await hero(page)
    .locator("svg, [class*='_dot_']")
    .evaluateAll((els) => els.filter((el) => getComputedStyle(el).animationName !== "none").length);
  expect(moving).toBe(0);
});

test("reduced motion: nothing animates and a period change snaps in one write", async ({
  browser,
}, testInfo) => {
  test.fixme(TRAFFIC_TABLE_ONLY, CHART_OFF); // BACKLOG-0214 reason: the Traffic chart is off for now
  const ctx = await contextWith(browser, testInfo, { reducedMotion: "reduce" });
  const page = await ctx.newPage();
  try {
    await open(page, "period=7d");
    await page.evaluate(() => {
      const w = window as unknown as { __dWrites: number };
      w.__dWrites = 0;
      const path = document.querySelector("svg path");
      new MutationObserver((ms) => (w.__dWrites += ms.length)).observe(path as Node, {
        attributes: true,
        attributeFilter: ["d"],
      });
    });
    await page
      .getByRole("navigation", { name: "Traffic period" })
      .getByRole("link", { name: "30 days" })
      .click();
    await expect(page).toHaveURL(/period=30d/);
    await page.waitForTimeout(400);
    expect(
      await page.evaluate(() => (window as unknown as { __dWrites: number }).__dWrites),
    ).toBeLessThanOrEqual(1);
    const moving = await page.locator(PANEL).evaluate((el) => el.getAnimations({ subtree: true }).length);
    expect(moving).toBe(0);
  } finally {
    await ctx.close();
  }
});

// ---- 5. Reflow, forced colors, color never alone -------------------------------------------------

test("reflow: no horizontal page scroll at 320, 390 and 640 CSS px (1.4.10, 200% zoom)", async ({
  browser,
}, testInfo) => {
  for (const width of [320, 390, 640]) {
    const ctx = await browser.newContext({
      storageState: testInfo.project.use.storageState,
      baseURL: testInfo.project.use.baseURL,
      viewport: { width, height: 800 },
    });
    const page = await ctx.newPage();
    try {
      for (const [tab, q] of [
        [TRAFFIC, "period=today"],
        [TRAFFIC, "period=7d&class=search"],
        [CRAWLERS, "period=30d"],
        [NOT_FOUND, "period=30d"],
        [STATEMENTS, ""],
        [SETTINGS, ""],
      ] as const) {
        await open(page, q, tab);
        const over = await page.evaluate(() => {
          const d = document.documentElement;
          const panel = document.querySelector(".tlr-admin-tabpanel") as HTMLElement;
          return Math.max(d.scrollWidth - d.clientWidth, panel.scrollWidth - panel.clientWidth);
        });
        expect(over, `${width}px ${tab || "/"} ${q}`).toBeLessThanOrEqual(1);
      }
    } finally {
      await ctx.close();
    }
  }
});

test("forced colors: the traffic table and a focus ring survive High Contrast", async ({ browser }, testInfo) => {
  // Cesar DOD-3: with the chart's forced-colors test fixme, the table that ships had no audit there.
  const ctx = await contextWith(browser, testInfo, { forcedColors: "active" });
  const page = await ctx.newPage();
  try {
    await open(page, "period=7d");
    const table = hero(page).getByRole("table");
    await expect(table).toBeVisible();
    const head = await table.locator("thead th").first().evaluate((el) => getComputedStyle(el).color);
    expect(head).not.toBe("rgba(0, 0, 0, 0)");
    await page.getByRole("button", { name: "Request explorer" }).focus();
    const outline = await page.evaluate(() => {
      const cs = getComputedStyle(document.activeElement as Element);
      return { style: cs.outlineStyle, color: cs.outlineColor };
    });
    expect(outline.style).not.toBe("none");
    expect(outline.color).not.toBe("rgba(0, 0, 0, 0)");
    await axeZero(page, "the traffic table under forced colors");
  } finally {
    await ctx.close();
  }
});

test("forced colors: lines, marks, the pressed bar and the focus ring survive High Contrast", async ({
  browser,
}, testInfo) => {
  test.fixme(TRAFFIC_TABLE_ONLY, CHART_OFF); // BACKLOG-0214 reason: the Traffic chart is off for now
  const ctx = await contextWith(browser, testInfo, { forcedColors: "active" });
  const page = await ctx.newPage();
  try {
    await open(page, "period=7d&class=search");
    const bar = await rows(page)
      .and(page.locator("[aria-pressed='true']"))
      .evaluate((el) => getComputedStyle(el, "::before").backgroundColor);
    expect(bar).not.toBe("rgba(0, 0, 0, 0)");
    const stroke = await hero(page)
      .locator("svg path")
      .first()
      .evaluate((el) => getComputedStyle(el).stroke);
    expect(stroke).not.toBe("none");
    // The row's focus ring is a transparent outline at rest in normal colors; forced colors must
    // paint it.
    await rows(page).first().focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    const outline = await page.evaluate(() => {
      const cs = getComputedStyle(document.activeElement as Element);
      return { style: cs.outlineStyle, color: cs.outlineColor };
    });
    expect(outline.style).not.toBe("none");
    expect(outline.color).not.toBe("rgba(0, 0, 0, 0)");
    // The crawl map is text only (0363): its day counts are text, which forced colors paints as
    // CanvasText; the ledger-data spec reads them on seeded fetches.
  } finally {
    await ctx.close();
  }
});

test("phone: 44px touch floors on the text buttons, and 'Show 10 more' lands on the tenth-plus-one page", async ({
  browser,
}, testInfo) => {
  const ctx = await browser.newContext({
    storageState: testInfo.project.use.storageState,
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  const page = await ctx.newPage();
  try {
    const floor = async (name: string) => {
      const h = await page
        .getByRole("button", { name })
        .first()
        .evaluate((el) => parseFloat(getComputedStyle(el, "::after").height));
      expect(h, `${name} touch target (§8.4)`).toBeGreaterThanOrEqual(44);
    };
    await open(page, "period=7d&class=search");
    for (const name of TRAFFIC_TABLE_ONLY ? ["Clear filter"] : ["Show as table", "Clear filter"])
      await floor(name);
    await open(page, "period=7d&class=search", CRAWLERS);
    await floor("Gap analysis");
    const more = matrix(page).getByRole("button", { name: /^Show \d+ more$/ });
    expect(await more.count(), "the seeded site has more than ten pages").toBeGreaterThan(0);
    await more.focus();
    await page.keyboard.press("Enter");
    const index = await page.evaluate(() => {
      const tr = document.activeElement?.closest("tr");
      return tr ? Array.from(tr.parentElement?.children ?? []).indexOf(tr) : -1;
    });
    expect(index).toBe(10);
  } finally {
    await ctx.close();
  }
});
