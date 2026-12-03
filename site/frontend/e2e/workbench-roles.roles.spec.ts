import { expect, test, type Page, type TestInfo } from "@playwright/test";

import {
  AUDIENCE_TABS,
  CONTENT_TABS,
  SITE_TABS,
  WORKBENCH_TABS,
  movedWorkbenchPath,
  refusedSectionRedirect,
  tabsFor,
  workbenchTabsFor,
  type WorkbenchTab,
} from "../app/lib/workbench-nav";
import { ROLE_ACCOUNTS, roleOfProject, type SuiteRole } from "./role-state";

// BACKLOG-0296 — the Workbench as each role sees it, walked tab by tab and subtab by subtab.
//
// This file runs three times, once in each role project (as-admin, as-editor, as-author; see
// playwright.config.ts), signed in as that role. Every expectation comes from
// app/lib/workbench-nav.ts, the one file that defines the rows and who sees them, so a tab added,
// moved or re-roled there is walked here without editing this spec. The unit test proves the data;
// this proves the browser draws it, for the role that is actually looking.
//
// Over every test: no response is a 403 and no visit lands on /login. A Workbench that offers a
// role something and then refuses it is the bug 0295 found; a lost session would make every other
// assertion here measure the login page.

// A section's own secondary row, by the <nav> label it renders under. Users has none. A row's
// tabs are filtered by role where it's drawn (rowFor), as the layouts filter them.
const SECTION_ROWS: Record<
  string,
  { label: string; tabs: readonly WorkbenchTab[] } | undefined
> = {
  content: { label: "Content sections", tabs: CONTENT_TABS },
  site: { label: "Site sections", tabs: SITE_TABS },
  audience: { label: "Audience sections", tabs: AUDIENCE_TABS },
  users: undefined,
};

// The ADR-0105 moved addresses a person may still hold (bookmarks, docs, emails). The CSV
// resource route (/workbench/analytics/requests) is a download, not a screen, and is left out.
const MOVED = [
  "/workbench/site-feeds",
  "/workbench/site-galleries",
  "/workbench/site-documents",
  "/workbench/tags",
  "/workbench/analytics",
  "/workbench/analytics?period=statements",
];

/** The secondary row `role` sees in `sectionId`, or undefined when the section has none. */
function rowFor(role: SuiteRole, sectionId: string) {
  const row = SECTION_ROWS[sectionId];
  return row && { label: row.label, tabs: tabsFor(role, row.tabs) };
}

function roleOf(info: TestInfo): SuiteRole {
  return roleOfProject(info.project.name);
}

/** Records every 403 and every /login landing for the life of the page. */
function watchRefusals(page: Page): string[] {
  const seen: string[] = [];
  page.on("response", (r) => {
    if (r.status() === 403) seen.push(`403 ${r.url()}`);
  });
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame() && new URL(f.url()).pathname === "/login")
      seen.push(`login ${f.url()}`);
  });
  return seen;
}

let refusals: string[] = [];
test.beforeEach(({ page }) => {
  refusals = watchRefusals(page);
});
test.afterEach(() => {
  expect(refusals, "no 403 and no /login, anywhere in the test").toEqual([]);
});

function bar(page: Page, label: string) {
  return page.getByRole("navigation", { name: label, exact: true });
}

async function expectRow(
  page: Page,
  label: string,
  tabs: readonly WorkbenchTab[],
) {
  await expect(bar(page, label).getByRole("link")).toHaveText(
    tabs.map((t) => t.label),
  );
}

async function expectCurrent(page: Page, label: string, tabLabel: string) {
  await expect(
    bar(page, label).getByRole("link", { name: tabLabel, exact: true }),
  ).toHaveAttribute("aria-current", "page");
}

/**
 * Clicks a tab, unless it is already the current one: the current tab is `pointer-events: none`
 * by design (Tab.module.scss), so it can't be clicked and needn't be; it is asserted current.
 */
async function clickTab(page: Page, label: string, tabLabel: string) {
  const link = bar(page, label).getByRole("link", {
    name: tabLabel,
    exact: true,
  });
  if ((await link.getAttribute("aria-current")) === "page") return;
  await link.click();
}

test("the primary bar is exactly this role's sections, in order", async ({
  page,
}, info) => {
  const role = roleOf(info);
  await page.goto("/workbench");
  await expect(page).toHaveURL(/\/workbench\/content$/);
  await expectRow(page, "Editor sections", workbenchTabsFor(role));
  await expectCurrent(page, "Editor sections", "Content");
});

test("every offered section and subtab, by deep link: it lands, and the right tabs are current", async ({
  page,
}, info) => {
  const role = roleOf(info);
  let visited = 0;
  for (const section of workbenchTabsFor(role)) {
    const row = rowFor(role, section.id);
    await page.goto(section.to);
    await expectRow(page, "Editor sections", workbenchTabsFor(role));
    await expectCurrent(page, "Editor sections", section.label);
    visited++;
    if (!row) continue;
    await expectRow(page, row.label, row.tabs);
    for (const sub of row.tabs) {
      await page.goto(sub.to);
      expect(new URL(page.url()).pathname, `${sub.to} lands on itself`).toBe(
        sub.to,
      );
      await expectCurrent(page, "Editor sections", section.label);
      await expectCurrent(page, row.label, sub.label);
      await expect(
        page.locator("main, .tlr-admin-tabpanel").first(),
      ).toBeVisible();
      visited++;
    }
  }
  expect(visited, "screens walked").toBeGreaterThan(0);
});

test("every offered section and subtab, by click: the bar takes you there", async ({
  page,
}, info) => {
  const role = roleOf(info);
  await page.goto("/workbench/content");
  for (const section of workbenchTabsFor(role)) {
    await clickTab(page, "Editor sections", section.label);
    await expectCurrent(page, "Editor sections", section.label);
    const row = rowFor(role, section.id);
    if (!row) {
      await expect(page).toHaveURL(new RegExp(`${section.to}$`));
      continue;
    }
    for (const sub of row.tabs) {
      await clickTab(page, row.label, sub.label);
      await expect(page).toHaveURL(new RegExp(`${sub.to}(\\?.*)?$`));
      await expectCurrent(page, row.label, sub.label);
    }
  }
});

test("every section this role is NOT offered sends it to Content, subtabs included", async ({
  page,
}, info) => {
  const role = roleOf(info);
  // Every address a tab owns, judged by the same rule the layout applies (most specific tab
  // wins): a refused section with all its subtabs, and a refused subtab inside an offered
  // section (an author's Content → Feeds, 0296 R-3).
  const paths = [
    ...WORKBENCH_TABS,
    ...Object.values(SECTION_ROWS).flatMap((r) => r?.tabs ?? []),
  ]
    .map((t) => t.to)
    .filter((to) => refusedSectionRedirect(to, role) !== null);
  if (paths.length === 0) {
    test.info().annotations.push({
      type: "note",
      description: `${role} is offered every section`,
    });
    return;
  }
  for (const path of paths) {
    await page.goto(path);
    await expect(page, `${role} at ${path}`).toHaveURL(/\/workbench\/content$/);
    await expectRow(page, "Editor sections", workbenchTabsFor(role));
  }
});

test("the ADR-0105 moved addresses land where they moved to, or on Content if that is refused", async ({
  page,
}, info) => {
  const role = roleOf(info);
  for (const old of MOVED) {
    const u = new URL(old, "http://x");
    const target = movedWorkbenchPath(u.pathname, u.search)!;
    const targetPath = new URL(target, "http://x").pathname;
    const allowed = refusedSectionRedirect(targetPath, role) === null;
    await page.goto(old);
    const landed = new URL(page.url());
    expect(landed.pathname, `${role}: ${old}`).toBe(
      allowed ? targetPath : "/workbench/content",
    );
  }
});

test("the Users roster shows what this role may see", async ({
  page,
}, info) => {
  const role = roleOf(info);
  if (role === "author") {
    // 0296 R-1: no Users screen for an author; the refused-sections test proves the redirect.
    test.info().annotations.push({
      type: "note",
      description: "an author has no Users screen",
    });
    return;
  }
  await page.goto("/workbench/users");
  await expect(page.getByText(ROLE_ACCOUNTS.editor)).toBeVisible();
  await expect(page.getByText(ROLE_ACCOUNTS.author)).toBeVisible();
  // The agency operator (the suite's admin login) is on every admin's roster and on no editor's
  // (0296 R-2: an editor reads editors and authors only).
  const agency = page.getByText("create@johnhiemstra.com", { exact: true });
  if (role === "editor") await expect(agency).toHaveCount(0);
  else await expect(agency).toBeVisible();
});

// BACKLOG-0349 AC-3. The page editor isn't under the Workbench layout, so this reads its own role:
// a null there offered an author a block the server refuses (found by the cold review, 2026-11-05).
test("the New Panel offers the raw Code block from editor up", async ({ page }, info) => {
  const role = roleOf(info);
  const slug = role === "author" ? "e2e-author-panel-page" : "e2e-admin-panel-page";
  const found = await page.request.get(`/api/pages/${slug}?preview=1`);
  if (!found.ok()) {
    const made = await page.request.post("/api/pages", {
      data: { slug, title: "E2E Panel Page", nav_area: "private", html: "", js: "", scss: "" },
    });
    expect(made.status(), await made.text()).toBe(201);
  }
  await page.goto(`/workbench/${slug}/content`);
  await page.getByRole("button", { name: /\+\s*panel/i }).first().click();
  await page.getByRole("tab", { name: "Code" }).click();
  await expect(page.getByRole("button", { name: /^code sample/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /^code raw html/i })).toHaveCount(
    role === "author" ? 0 : 1,
  );
});

test("the page editor opens for a page this role may edit", async ({
  page,
}, info) => {
  const role = roleOf(info);
  let slug: string;
  if (role === "author") {
    // An author edits only its own pages (ADR-0027). It makes one the first time, through the
    // same API the Workbench's New page uses; a rerun finds it.
    slug = "e2e-author-own-page";
    const found = await page.request.get(`/api/pages/${slug}?preview=1`);
    if (!found.ok()) {
      const made = await page.request.post("/api/pages", {
        data: {
          slug,
          title: "E2E Author Own Page",
          nav_area: "private",
          html: "",
          js: "",
          scss: "",
        },
      });
      expect(made.status(), await made.text()).toBe(201);
    }
  } else {
    slug = "about";
  }
  await page.goto(`/workbench/${slug}`);
  await expect(
    page.getByRole("navigation", { name: "Page sections" }),
  ).toBeVisible();
  // An author's page list holds its own page and nothing else (ADR-0027); its Edit is the way in.
  if (role === "author") {
    await page.goto("/workbench/content");
    const row = page.getByRole("row", { name: /E2E Author Own Page/ });
    await expect(row).toBeVisible();
    await row.getByRole("link", { name: "Edit" }).click();
    await expect(page).toHaveURL(new RegExp(`/workbench/${slug}`));
    await expect(
      page.getByRole("navigation", { name: "Page sections" }),
    ).toBeVisible();
  }
});
