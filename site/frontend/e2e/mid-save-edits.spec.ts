import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import { settle } from "./workbench-walk";

// BACKLOG-0285: the feeds form and the page editor keep an edit typed during a save.
//
// The same mechanism 0264 reproduced for galleries (e2e/gallery-save-on-leave.spec.ts (b)):
// when a save returned, the form took the values on screen *now* as saved, so an edit typed
// while the PUT was in flight was marked clean and never sent. Each case holds the FIRST PUT
// in flight, types the second edit, then releases the PUT inside that edit's own 900 ms
// debounce — the moment the old code took the screen as saved. The truth is read back from
// the API; what the form shows proves nothing.
//
// The feeds form also gets 0264's (a): leaving within 900 ms of typing still saves (AC-3).
// The page editor already saves on navigate (FORMS-02), so it has no (a) here.

const FEED = "e2e-mid-save-feed";
const FEED_TITLE = "Mid Save Feed";
const PAGE = "e2e-mid-save";

/** Hold the first PUT to the Workbench until `release()` is called. */
async function holdFirstPut(page: Page): Promise<() => void> {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let holding = true;
  await page.route("**/workbench/**", async (route) => {
    if (route.request().method() === "PUT" && holding) {
      holding = false;
      await held;
    }
    await route.continue();
  });
  return release;
}

const nextPut = (page: Page) =>
  page.waitForRequest(
    (r) => r.method() === "PUT" && r.url().includes("/workbench"),
  );

// ── The site feeds form (/workbench/content/feeds) ─────────────────────────────────────────

async function provisionFeed(request: APIRequestContext): Promise<void> {
  const current = await (await request.get("/api/site-settings")).json();
  const others = (current.feeds ?? []).filter(
    (f: { name?: string }) => f?.name !== FEED,
  );
  const put = await request.put("/api/site-settings", {
    data: {
      feeds: [
        ...others,
        {
          name: FEED,
          title: FEED_TITLE,
          kind: "rss",
          url: "https://example.com/rss",
          count: 5,
        },
      ],
    },
  });
  expect(put.ok(), `feed bind failed: ${await put.text()}`).toBeTruthy();
}

async function storedFeedTitle(
  request: APIRequestContext,
): Promise<string | undefined> {
  const s = await (await request.get("/api/site-settings")).json();
  return s.feeds?.find((f: { name?: string }) => f.name === FEED)?.title;
}

async function openFeed(page: Page) {
  await settle(page, "/workbench/content/feeds");
  await page
    .getByRole("row", { name: new RegExp(FEED) })
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  return page.getByLabel("Display Title", { exact: true });
}

test.describe("BACKLOG-0285: the site feeds form keeps mid-save and leave-time edits", () => {
  test.beforeEach(async ({ request }) => {
    await provisionFeed(request);
  });

  test("(a) leaving within 900 ms of typing still saves the edit", async ({
    page,
    request,
  }) => {
    const title = await openFeed(page);
    const typed = `left quickly ${Date.now()}`;
    await title.fill(typed);
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Pages", exact: true }).click();
    await expect(page).toHaveURL(/\/workbench\/content\/?$/);
    await expect
      .poll(() => storedFeedTitle(request), {
        message: "the title typed before leaving is stored",
        timeout: 8_000,
      })
      .toBe(typed);
  });

  test("(b) an edit typed while a save is in flight is saved too", async ({
    page,
    request,
  }) => {
    const release = await holdFirstPut(page);
    const title = await openFeed(page);
    const first = `in flight ${Date.now()}`;
    const firstPut = nextPut(page);
    await title.fill(first);
    await firstPut;
    const second = `${first} and after`;
    await title.fill(second);
    release();
    await expect
      .poll(() => storedFeedTitle(request), {
        message: "the feed title typed mid-save is stored",
        timeout: 8_000,
      })
      .toBe(second);
    await page.reload();
    await expect
      .poll(() => storedFeedTitle(request), {
        message: "and it is still stored after a reload",
        timeout: 4_000,
      })
      .toBe(second);
  });
});

// ── The page editor (/workbench/:slug) ─────────────────────────────────────────────────────

async function storedPageTitle(
  request: APIRequestContext,
): Promise<string | undefined> {
  const res = await request.get(`/api/pages/${PAGE}?preview=1`);
  return res.ok() ? (await res.json()).title : undefined;
}

test.describe("BACKLOG-0285: the page editor keeps an edit typed mid-save", () => {
  test.beforeEach(async ({ request }) => {
    // A disposable draft page this file owns: created here, deleted after. Never a real page.
    if (!(await request.get(`/api/pages/${PAGE}?preview=1`)).ok()) {
      const created = await request.post("/api/pages", {
        data: {
          slug: PAGE,
          title: "Mid Save",
          html: "<p>Mid save.</p>",
          js: "",
          scss: "",
          content_mode: "code",
          nav_area: "private",
        },
      });
      expect(
        created.ok(),
        `could not create ${PAGE}: ${created.status()} ${await created.text()}`,
      ).toBe(true);
    }
  });

  test.afterEach(async ({ request }) => {
    await request.delete(`/api/pages/${PAGE}`);
  });

  test("(b) a title typed while a save is in flight is saved too", async ({
    page,
    request,
  }) => {
    const release = await holdFirstPut(page);
    await settle(page, `/workbench/${PAGE}`);
    const title = page.getByLabel("Page Title", { exact: true });
    const first = `In flight ${Date.now()}`;
    const firstPut = nextPut(page);
    await title.fill(first);
    await firstPut;
    const second = `${first} and after`;
    await title.fill(second);
    release();
    await expect
      .poll(() => storedPageTitle(request), {
        message: "the page title typed mid-save is stored",
        timeout: 8_000,
      })
      .toBe(second);
    await page.reload();
    await expect
      .poll(() => storedPageTitle(request), {
        message: "and it is still stored after a reload",
        timeout: 4_000,
      })
      .toBe(second);
  });
});
