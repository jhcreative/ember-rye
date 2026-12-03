import { appendFileSync } from "node:fs";

import {
  expect,
  test,
  type Page,
  type PlaywrightWorkerArgs,
  type TestInfo,
} from "@playwright/test";

import { expectNoSeriousA11yViolations, runAxe } from "./axe";
import { CHART_OFF, TRAFFIC_TABLE_ONLY } from "./traffic-view";

// BACKLOG-0265 — the Audience views WITH RECORDED TRAFFIC. The opt-in half of the Traffic Ledger
// e2e (PR #240, John: "tests should accommodate empty state" and "we don't want seed data to ship
// to prod ever").
//
// WHY A SEPARATE FILE AND PROJECT. The default Tier 3 runs a cold instance with no traffic log, and
// every default spec now holds on that empty ledger (workbench-analytics*.spec.ts, workbench-ia).
// What is left here needs things only recorded traffic can give: a page-shaped 404 to redirect, a
// closed month, a line in the current hour, a crawler's fetch, a line that moves when the period
// changes. None of it can be made honestly through the product, so it runs only in the
// `chromium-ledger-data` project, which playwright.config.ts DEFINES only when E2E_ACCESS_LOG
// names the instance's access log — absent from the default run, never a skip inside it (PP-10).
//
// THE RECIPE (docs/runbooks/local-gate.md, "the 0265-surface Tier 2"): a disposable instance,
// `tools/traffic-fixture/make_series.py <site>/access-log/access.log --days 40`, the backend's
// `python -m core.traffic.ingest --catch-up`, then
//   E2E_ACCESS_LOG=<site>/access-log/access.log E2E_BASE_URL=… npx playwright test --project=chromium-ledger-data
// The synthetic log is written to that instance's ./access-log only; nothing here ships.
//
// WRITES. The redirects this story exists to add (to paths the 404 ledger reports as broken), the
// one live-hour line appended to the instance's own log, and /summer-sessions (published for the
// stale-crawler row, deleted afterwards). All on the disposable instance, never a real page.

const PANEL = ".tlr-admin-tabpanel";
const HERO = "What reached your site · Source: server log";
const MATRIX = /Who can find each page/;
const LEDGER = /Pages that weren.t there/;
const LIST = "Statements · Source: server log";
const LETTER_CONTENT_PX = (8.5 - 1.2) * 96; // US Letter minus the 0.6in side margins (§5.4)

const TRAFFIC = "";
const CRAWLERS = "/crawlers";
const NOT_FOUND = "/not-found";
const STATEMENTS = "/statements";
async function open(page: Page, query = "period=7d", tab = TRAFFIC) {
  await page.goto(`/workbench/audience${tab}${query ? `?${query}` : ""}`);
  await expect(page.locator(PANEL).getByRole("heading").first()).toBeVisible();
}
const hero = (page: Page) => page.getByRole("region", { name: HERO });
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

async function openList(page: Page) {
  await page.goto("/workbench/audience/statements");
  await expect(
    page.getByRole("heading", { level: 1, name: "Statements" }),
  ).toBeVisible();
  return page.getByRole("region", { name: LIST });
}

/** The newest closed month's address, read from the list's own CSV link. */
async function newestMonth(page: Page): Promise<string> {
  const list = await openList(page);
  const href = await list
    .getByRole("link", { name: /as CSV$/ })
    .first()
    .getAttribute("href");
  const m = href?.match(/\/statements\/(\d{4}-\d{2})\.csv$/);
  expect(
    m,
    "the seed closed at least one month (make_series.py --days 40 + catch-up)",
  ).not.toBeNull();
  return (m as RegExpMatchArray)[1];
}

// /summer-sessions is the page make_series.py seeds as one the crawlers stopped visiting (Bing 2
// days before the seed's end, Google 8); publishing it is what gives its fetches a matrix row.
const STALE = { slug: "summer-sessions", title: "Summer Sessions" };

async function editorApi(
  playwright: PlaywrightWorkerArgs["playwright"],
  testInfo: TestInfo,
) {
  return playwright.request.newContext({
    baseURL: testInfo.project.use.baseURL,
    storageState: testInfo.project.use.storageState,
  });
}

test.beforeAll(async ({ playwright }, testInfo) => {
  const api = await editorApi(playwright, testInfo);
  try {
    if (
      (await api.get(`/api/pages/${STALE.slug}?preview=1`)).status() === 404
    ) {
      const created = await api.post("/api/pages", {
        data: {
          slug: STALE.slug,
          title: STALE.title,
          html: "",
          js: "",
          scss: "",
          nav_area: "private",
        },
      });
      expect(
        created.ok(),
        `create ${STALE.slug}: ${await created.text()}`,
      ).toBe(true);
    }
    const published = await api.put(`/api/pages/${STALE.slug}`, {
      data: {
        title: STALE.title,
        status: "published",
        html: "",
        js: "",
        scss: "",
      },
    });
    expect(
      published.status(),
      `publish ${STALE.slug}: ${await published.text()}`,
    ).toBe(200);
  } finally {
    await api.dispose();
  }
});

test.afterAll(async ({ playwright }, testInfo) => {
  const api = await editorApi(playwright, testInfo);
  try {
    const gone = await api.delete(`/api/pages/${STALE.slug}`);
    expect([204, 404], `delete ${STALE.slug}: ${await gone.text()}`).toContain(
      gone.status(),
    );
  } finally {
    await api.dispose();
  }
});

test.use({ video: "on" });

// One synthetic page view in the CURRENT hour, written by the test itself, so the live dot never
// depends on how long ago the seed ran (a CI build can cross an hour boundary). The local stack's
// Caddy logs to stdout (P-7), so nothing else writes this file. Documentation-range address,
// site.example host: the same synthetic shape as the seed (Orly A.3).
function writeOpenHourLine(): void {
  const path = process.env.E2E_ACCESS_LOG;
  expect(
    path,
    "set E2E_ACCESS_LOG to the instance's ./access-log/access.log (the ticket's recipe)",
  ).toBeTruthy();
  const rec = {
    level: "info",
    ts: Date.now() / 1000,
    logger: "http.log.access.log0",
    msg: "handled request",
    request: {
      remote_ip: "198.51.100.240",
      client_ip: "198.51.100.240",
      proto: "HTTP/2.0",
      method: "GET",
      host: "site.example",
      uri: "/about",
    },
    bytes_read: 0,
    duration: 0.004,
    size: 2048,
    status: 200,
    user_agent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0",
    referer: "",
  };
  appendFileSync(path as string, JSON.stringify(rec) + "\n");
}

// ---- Moved here from workbench-analytics-integration.spec.ts (the whole file). ----

test("Today's open hour draws a live dot (a line in the current hour)", async ({
  page,
}) => {
  test.fixme(TRAFFIC_TABLE_ONLY, CHART_OFF); // BACKLOG-0214 reason: the Traffic chart is off for now
  writeOpenHourLine();
  await open(page, "period=today");
  const dots = page
    .getByRole("region", { name: HERO })
    .locator("[class*='_live_']");
  expect(
    await dots.count(),
    "no live dot although the log has a line in the current UTC hour",
  ).toBeGreaterThan(0);
});

test("a matrix cell names the agent itself, from the API's last_family_label (C-27)", async ({
  page,
}) => {
  await open(page, "period=30d", "/crawlers");
  const table = page
    .getByRole("region", { name: /Who can find each page/ })
    .getByRole("table");
  // The cell's words are "{agent}, {when}, …": a column name alone ("Google, …") would mean the
  // label never reached the view.
  await expect(table.getByText(/^Googlebot, /).first()).toBeAttached();
});

test("the closed statement reads the S5 fields as the backend sends them", async ({
  page,
}) => {
  await open(page, "", "/statements");
  // The OLDEST closed statement: the seed's first month, partial and with nothing before it. The
  // newest is only that month until the series crosses a second month end — on the 1st of a month
  // it is a FULL month with a previous one (2026-10-01: September full, August partial).
  const csv = page.getByRole("link", { name: /as CSV$/ }).last();
  const month = (await csv.getAttribute("href"))?.match(
    /(\d{4}-\d{2})\.csv$/,
  )?.[1];
  expect(month, "the seed closed at least one month").toBeTruthy();
  await page.goto(`/workbench/audience/statements/${month}`);
  // PathCount.previous_count is sent (null before the record began), so Top pages has a Change
  // column and says "—", never "new", for a month with nothing recorded before it.
  const top = page.locator("section", {
    has: page.getByRole("heading", { name: /Top pages · / }),
  });
  await expect(top.getByRole("columnheader", { name: "Change" })).toBeVisible();
  // The daily series carries nulls for the unrecorded days; the partial-month note says there is
  // no previous statement rather than claiming one.
  await expect(
    page.getByText(
      /Partial month\. .* and there is no [A-Z][a-z]+ statement to compare it with\./,
    ),
  ).toBeVisible();
});

// ---- Moved here from workbench-analytics-ledger.spec.ts. ----

test("Add redirect opens pre-filled, writes nothing until saved, then says what it did", async ({
  page,
}) => {
  await open(page, "period=7d", NOT_FOUND);
  const row = ledger(page)
    .locator("tr")
    .filter({ has: page.getByRole("button", { name: "Add redirect" }) })
    .first();
  expect(
    await row.count(),
    "the seeded log (P-7) has a page-shaped 404 to redirect",
  ).toBeGreaterThan(0);
  const add = row.getByRole("button", { name: "Add redirect" });
  const from = await row.locator("span[title]").first().getAttribute("title");
  expect(from, "the row names its path").toBeTruthy();
  const status = async () =>
    (await page.request.get(from!, { maxRedirects: 0 })).status();
  expect(await status()).toBe(404);

  await add.click();
  const panel = page.getByRole("dialog", { name: "Add a redirect" });
  await expect(panel).toBeVisible();
  await expect(panel.getByText(from!, { exact: true })).toBeVisible();
  await expectNoSeriousA11yViolations(page, "dialog");
  await panel.getByRole("button", { name: "Cancel" }).click();
  await expect(panel).toBeHidden();
  await expect(add).toBeFocused(); // the native dialog hands focus back to its opener (§8.4)
  expect(await status(), "cancel wrote nothing").toBe(404);

  await add.click();
  await panel.getByRole("combobox", { name: "To" }).click();
  const option = page.getByRole("option").first();
  expect(
    await option.count(),
    "the instance has a published page to send it to",
  ).toBeGreaterThan(0);
  await option.click();
  await panel.getByRole("button", { name: "Add redirect" }).click();
  await expect(
    page.getByText(
      new RegExp(
        `Redirect added\\. ${from!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} now goes to`,
      ),
    ),
  ).toBeVisible();
  await expect(panel).toBeHidden();
  // The row stays (history is history) and now reads as handled (D-36).
  const handled = ledger(page).locator("tr", {
    has: page.locator(`span[title="${from}"]`),
  });
  await expect(handled.getByText("Redirect added")).toBeVisible();
  expect([301, 308]).toContain(await status());
});

// ---- Moved here from workbench-analytics-a11y.spec.ts (PR #240): each needs recorded traffic. ----

test("axe: zero violations on the Add a redirect panel", async ({ page }) => {
  await open(page, "period=7d", NOT_FOUND);
  const add = ledger(page)
    .getByRole("button", { name: "Add redirect" })
    .first();
  expect(
    await add.count(),
    "the seeded log has a page-shaped 404 to redirect",
  ).toBeGreaterThan(0);
  await add.click();
  await expect(
    page.getByRole("dialog", { name: "Add a redirect" }),
  ).toBeVisible();
  await axeZero(page, "the Add a redirect panel", "dialog");
});

test("axe: zero violations on a closed month's statement", async ({ page }) => {
  const month = await newestMonth(page);
  await page.goto(`/workbench/audience/statements/${month}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await axeZero(page, `statement ${month}`);
});

test("keyboard only: Tab from the period switch reaches a row's Add redirect on Not found", async ({
  page,
}) => {
  await open(page, "period=7d", NOT_FOUND);
  await page
    .getByRole("navigation", { name: "Traffic period" })
    .getByRole("link", { name: "Today" })
    .focus();
  let reached = false;
  for (let i = 0; i < 60 && !reached; i++) {
    await page.keyboard.press("Tab");
    reached = await page.evaluate(
      () => document.activeElement?.textContent?.trim() === "Add redirect",
    );
  }
  expect(reached, 'the Not found walk reaches "Add redirect"').toBe(true);
});

test("the map reads as text: a stopped page shows its day counts, and there are no marks (0363)", async ({
  browser,
}, testInfo) => {
  // BACKLOG-0363 (John, 2026-10-05): "make 'text' the only view and get rid of 'marks' option
  // altogether". Under forced colors too: text is painted CanvasText by the system, where the
  // marks needed their own three system colours (D-25, retired).
  const ctx = await browser.newContext({
    storageState: testInfo.project.use.storageState,
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 1280, height: 900 },
    forcedColors: "active",
  });
  const page = await ctx.newPage();
  try {
    // The hourly crawls give "today"; the seed's /summer-sessions was last fetched days ago.
    await open(page, "period=7d", CRAWLERS);
    const m = matrix(page);
    await expect(m.getByRole("button", { name: /Show as (text|marks)/ })).toHaveCount(0);
    await expect(m.locator("[class*='_mark_'], [class*='_bad_'], [data-recency]")).toHaveCount(0);
    const stale = m.locator("tbody tr", { hasText: `/${STALE.slug}` });
    await expect(stale, "the row the seed's stopped-crawling page needs (published by beforeAll)").toHaveCount(1);
    const shown = (await stale.locator("td > span[aria-hidden='true']").allTextContents()).map((t) => t.trim());
    expect(
      shown.some((t) => /^([2-9]|[12]\d|30)d!?$/.test(t)),
      `a day count of 2d or more on /${STALE.slug}: ${JSON.stringify(shown)} (a make_series.py seed with STALE_PATH)`,
    ).toBe(true);
    for (const t of shown) expect(t, "every short form is one the key explains").toMatch(/^(today|\d+d)!?$|^–$/);
    const everyToday = await m.locator("td > span[aria-hidden='true']", { hasText: /^today!?$/ }).count();
    expect(everyToday, "the hourly crawls give today's fetches").toBeGreaterThan(0);
  } finally {
    await ctx.close();
  }
});

test("keyboard only: Add redirect — Escape hands focus back; a saved redirect lands focus on its badge", async ({
  page,
}) => {
  await open(page, "period=7d", NOT_FOUND);
  const row = ledger(page)
    .locator("tr")
    .filter({ has: page.getByRole("button", { name: "Add redirect" }) })
    .first();
  expect(
    await row.count(),
    "the seeded log (P-7) has a page-shaped 404 to redirect",
  ).toBeGreaterThan(0);
  const from = await row.locator("span[title]").first().getAttribute("title");
  const add = row.getByRole("button", { name: "Add redirect" });
  await add.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: "Add a redirect" });
  await expect(panel).toBeVisible();
  const inside = await page.evaluate(
    () => !!document.activeElement?.closest("dialog"),
  );
  expect(inside, "focus moves into the panel").toBe(true);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(add).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(panel).toBeVisible();
  await panel.getByRole("combobox", { name: "To" }).focus();
  await page.keyboard.press("ArrowDown");
  const option = page.getByRole("option").first();
  expect(
    await option.count(),
    "the instance has a published page to send it to",
  ).toBeGreaterThan(0);
  await page.keyboard.press("Enter");
  await panel.getByRole("button", { name: "Add redirect" }).focus();
  await page.keyboard.press("Enter");
  await expect(panel).toBeHidden();
  const handled = ledger(page).locator("tr", {
    has: page.locator(`span[title="${from}"]`),
  });
  await expect(handled.getByText("Redirect added")).toBeVisible();
  // The opener is gone (the row now reads as handled); focus lands on the badge that replaced
  // it, so the next Tab continues from this row rather than from the top of the page.
  const focused = await page.evaluate(
    () => document.activeElement?.textContent?.trim() ?? "",
  );
  expect(focused).toBe("Redirect added");
});

test("keyboard only: into a statement and back, focus lands on each page's heading", async ({
  page,
}) => {
  await open(page, "", STATEMENTS);
  const cell = page
    .getByRole("region", { name: LIST })
    .getByRole("row")
    .nth(1)
    .getByRole("button")
    .first();
  await cell.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/statements\/\d{4}-\d{2}$/);
  const h1 = page.getByRole("heading", { level: 1 });
  await expect(h1).toBeFocused();
  await page.getByRole("link", { name: "← All statements" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/workbench\/audience\/statements$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Statements" }),
  ).toBeFocused();
});

test("motion: a period change keeps the same rows and morphs them; the draw-in and the dot's entrance never replay", async ({
  page,
}) => {
  test.fixme(TRAFFIC_TABLE_ONLY, CHART_OFF); // BACKLOG-0214 reason: the Traffic chart is off for now
  await open(page);
  await settleEntrances(page);
  // Tag the first row's line so a re-mount would show up as a missing tag.
  await hero(page)
    .locator("svg")
    .first()
    .evaluate((el) => ((el as SVGElement).dataset.s6 = "kept"));
  await page.evaluate(() => {
    const w = window as unknown as { __dWrites: number };
    w.__dWrites = 0;
    const path = document.querySelector("[data-s6='kept'] path");
    new MutationObserver((ms) => (w.__dWrites += ms.length)).observe(
      path as Node,
      {
        attributes: true,
        attributeFilter: ["d"],
      },
    );
  });
  await page
    .getByRole("navigation", { name: "Traffic period" })
    .getByRole("link", { name: "Today" })
    .click();
  await expect(page).toHaveURL(/period=today/);
  await expect(hero(page).locator("svg[data-s6='kept']")).toHaveCount(1); // no re-mount flash (§7.2)
  // The entrance motions belong to the first paint only (D-47): not to a period change, where
  // Today's live dots take over from 7 days' plain ones…
  expect(await entrances(page), "no dot fades back in on a period change").toBe(
    0,
  );
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __dWrites: number }).__dWrites,
      ),
    )
    .toBeGreaterThan(2); // tweened frame by frame, not swapped
  // …and not to the chart coming back from its table.
  await hero(page).getByRole("button", { name: "Show as table" }).click();
  await hero(page).getByRole("button", { name: "Show as chart" }).click();
  expect(
    await entrances(page),
    "no draw-in when the chart returns from its table",
  ).toBe(0);
});

/** Wait out the first paint's own entrance (the wipe and the dot's fade), so what runs after an
 *  action is the action's doing. Infinite and multi-second animations (the breath) are skipped. */
async function settleEntrances(page: Page) {
  await page.locator(PANEL).evaluate(async (el) => {
    const short = el
      .getAnimations({ subtree: true })
      .filter(
        (a) => Number(a.effect?.getComputedTiming().endTime ?? Infinity) < 2000,
      );
    await Promise.all(short.map((a) => a.finished.catch(() => undefined)));
  });
}

/** Entrance motions (draw-in wipe, the dot's fade-in) currently playing in the hero. */
function entrances(page: Page) {
  return hero(page)
    .locator("svg, [class*='_dot_']")
    .evaluateAll(
      (els) =>
        els.filter((el) =>
          el
            .getAnimations()
            .some(
              (a) =>
                a.playState === "running" &&
                /tlr-traffic-(wipe|appear)/.test(
                  (a as CSSAnimation).animationName,
                ),
            ),
        ).length,
    );
}

// ---- Moved here from workbench-analytics-statements.spec.ts: each needs a CLOSED month. ----

test("the list offers each closed month, a CSV download and a print-once PDF link", async ({
  page,
}) => {
  const list = await openList(page);
  // Statements is its own Audience tab, lit in the sticky row; a closed month has no window to
  // switch, so the period switch is not offered here.
  await expect(
    page
      .getByRole("navigation", { name: "Audience sections" })
      .getByRole("link", { name: "Statements" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("navigation", { name: "Traffic period" }),
  ).toHaveCount(0);
  for (const h of [
    "Period",
    "Closed on",
    "Pages people read",
    "AI answer fetches",
    "Broken links",
    "Download",
  ]) {
    await expect(list.getByRole("columnheader", { name: h })).toBeVisible();
  }
  const csv = list
    .getByRole("link", { name: /^Download the .+ statement as CSV$/ })
    .first();
  await expect(csv).toHaveAttribute("download", "");
  await expect(csv).toHaveAttribute(
    "href",
    /^\/api\/analytics\/statements\/\d{4}-\d{2}\.csv$/,
  );
  const pdf = list
    .getByRole("link", { name: /^Open .+ statement and print or save as PDF$/ })
    .first();
  await expect(pdf).toHaveAttribute(
    "href",
    /^\/workbench\/audience\/statements\/\d{4}-\d{2}\?print=1$/,
  );
  await expect(
    list.getByText(
      /^Next statement: [A-Z][a-z]+ \d{4}, closes on [A-Z][a-z]+ 1\.$/,
    ),
  ).toBeVisible();

  // The CSV is a real attachment the session cookie reaches (contract §3, AC-3).
  const res = await page.request.get(
    (await csv.getAttribute("href")) as string,
  );
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("text/csv");
  expect(res.headers()["content-disposition"]).toMatch(
    /^attachment; filename="[a-z0-9-]+-traffic-\d{4}-\d{2}\.csv"$/,
  );
});

test("the period cell opens the statement: one h1, six numbered sections, the Audience tab still lit", async ({
  page,
}) => {
  const list = await openList(page);
  await list.getByRole("row").nth(1).getByRole("button").first().click();
  await expect(page).toHaveURL(
    /\/workbench\/audience\/statements\/\d{4}-\d{2}$/,
  );
  await expect(
    page.getByRole("heading", { level: 1, name: /Traffic statement/ }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { level: 2 })).toHaveCount(7); // six sections + Notes
  await expect(
    page.getByText(
      /^Closed [A-Z][a-z]+ \d+, \d{4}, \d{2}:\d{2} UTC · Classification /,
    ),
  ).toBeVisible();
  await expect(page.getByText(/\(UTC\)/).first()).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Editor sections" })
      .getByRole("link", { name: "Audience" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.locator("[aria-hidden='true']", { hasText: "CLOSED" }),
  ).toHaveCount(1);
  await expect(page.locator("tbody th[scope='rowgroup']")).toHaveCount(4);
  await expect(page.getByText("All requests")).toBeVisible();
  await page.getByRole("link", { name: "← All statements" }).click();
  await expect(page).toHaveURL(/\/workbench\/audience\/statements$/);
});

test("the Closed stamp animates on the first open only, and never under reduced motion", async ({
  browser,
}, testInfo) => {
  const make = (reducedMotion: "reduce" | "no-preference") =>
    browser.newContext({
      storageState: testInfo.project.use.storageState,
      baseURL: testInfo.project.use.baseURL,
      reducedMotion,
    });
  const stampAnimation = (page: Page) =>
    page
      .locator("[aria-hidden='true']", { hasText: "CLOSED" })
      .evaluate((el) => getComputedStyle(el).animationName);

  const ctx = await make("no-preference");
  const page = await ctx.newPage();
  try {
    const month = await newestMonth(page);
    await page.evaluate(
      (m) => localStorage.removeItem(`tlr-statement-stamped:${m}`),
      month,
    );
    // A browser-rendered open (from the list) is the one that gets the moment. The period cell
    // is the row's activate button (ADR-0031), a client navigation.
    const openNewest = async () => {
      await page
        .getByRole("region", { name: LIST })
        .getByRole("row")
        .nth(1)
        .getByRole("button")
        .first()
        .click();
      await expect(page).toHaveURL(new RegExp(`/statements/${month}$`));
    };
    await openNewest();
    expect(await stampAnimation(page)).not.toBe("none");
    expect(
      await page.evaluate(
        (m) => localStorage.getItem(`tlr-statement-stamped:${m}`),
        month,
      ),
    ).toBe("1");

    await page.getByRole("link", { name: "← All statements" }).click();
    await openNewest();
    expect(await stampAnimation(page)).toBe("none");
  } finally {
    await ctx.close();
  }

  const calm = await make("reduce");
  const p2 = await calm.newPage();
  try {
    const month = await newestMonth(p2);
    await p2.evaluate(
      (m) => localStorage.removeItem(`tlr-statement-stamped:${m}`),
      month,
    );
    await p2.goto(`/workbench/audience/statements/${month}`);
    expect(await stampAnimation(p2)).toBe("none");
  } finally {
    await calm.close();
  }
});

test("print: the chrome is gone, the sheet fits US Letter, and the PDF renders", async ({
  page,
}, testInfo) => {
  const month = await newestMonth(page);
  await page.goto(`/workbench/audience/statements/${month}`);
  await page.emulateMedia({ media: "print" });

  for (const hidden of [
    page.locator(".tlr-site-header"),
    page.getByRole("navigation", { name: "Editor sections" }),
    page.getByRole("button", { name: "Print or save PDF" }),
    page.getByRole("link", { name: "← All statements" }),
  ]) {
    await expect(hidden).toBeHidden();
  }
  await expect(
    page.locator("[aria-hidden='true']", { hasText: "CLOSED" }),
  ).toBeVisible();
  // The editor's 100dvh scroll frame is unframed on paper, or the PDF stops at sheet one.
  await expect(page.locator(".tlr-admin-tabpanel")).toHaveCSS(
    "overflow-y",
    "visible",
  );
  await expect(page.locator("body")).toHaveCSS("overflow-y", "visible");
  const sheet = page
    .locator("article")
    .filter({ has: page.getByRole("heading", { level: 1 }) });
  const width = await sheet.evaluate((el) => el.getBoundingClientRect().width);
  // The PDF renders at the page's content width; on screen at print media the sheet must not
  // demand more than a Letter sheet's measure (nothing is ever scaled to fit, §5.4).
  await page.setViewportSize({
    width: Math.floor(LETTER_CONTENT_PX),
    height: 1000,
  });
  const atLetter = await sheet.evaluate(
    (el) => el.scrollWidth <= el.clientWidth + 1,
  );
  expect(
    atLetter,
    `statement sheet overflows a Letter measure (was ${width}px wide on screen)`,
  ).toBe(true);
  await testInfo.attach("statement-print.png", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });

  const pdf = await page.pdf({ format: "Letter", preferCSSPageSize: true });
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  expect(pdf.length).toBeGreaterThan(10_000);
  await testInfo.attach("statement.pdf", {
    body: pdf,
    contentType: "application/pdf",
  });
});

test("?print=1 prints once after fonts are ready, then drops the flag", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { __prints: number }).__prints = 0;
    window.print = () => {
      (window as unknown as { __prints: number }).__prints += 1;
    };
  });
  const month = await newestMonth(page);
  await page.goto(`/workbench/audience/statements/${month}?print=1`);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __prints: number }).__prints),
    )
    .toBe(1);
  await expect(page).toHaveURL(new RegExp(`/statements/${month}$`));
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as unknown as { __prints: number }).__prints,
    ),
  ).toBe(0);
});

test("axe: no serious WCAG 2.1 AA violation on the list or a statement", async ({
  page,
}) => {
  const month = await newestMonth(page);
  await expectNoSeriousA11yViolations(page, ".tlr-admin-tabpanel");
  await page.goto(`/workbench/audience/statements/${month}`);
  await expectNoSeriousA11yViolations(page, ".tlr-admin-tabpanel");
});
