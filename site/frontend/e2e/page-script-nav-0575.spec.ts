/**
 * BACKLOG-0575 — a code page's script on a client-side navigation, bounded (lib/page-script.ts
 * rules 4 to 6; Orly's RTS-6 read and Cesar's review, 2026-12-02).
 *
 * Client navigation happens only inside a HYDRATED document, and a module page is one (ADR-0093):
 * a brochure page navigates as a multi-page site. So each test enters at a module page (/shop,
 * /providers or /blog), navigates to A with the router, and from there every move is a click on a
 * body link, which the page's delegated link handler turns into a React Router navigation.
 * A carries a script that counts its runs on `window` and adds a document listener.
 *
 *   1. Arriving at A runs its script once; a revalidation of the same arrival runs nothing; going
 *      to B and back runs it once more (once per arrival), and its listener once per run.
 *   2. From A, a link to /login or /workbench is a FULL document load: the window that held the
 *      script's listeners is gone when the admin page draws.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

const A = "e2e-0575-a";
const B = "e2e-0575-b";

function body(slug: string, links: string) {
  return [`<p id="${slug}-here">Page ${slug}.</p>`, links].join("\n");
}

// Enter A by a client navigation from a hydrated module page: the shop on the gate's modules,
// the directory or the blog index where those are what the instance carries.
async function enterA(page: Page) {
  let entry = "";
  for (const path of ["/shop", "/providers", "/blog"]) {
    if ((await page.request.get(path)).ok()) {
      entry = path;
      break;
    }
  }
  expect(entry, "this instance has no module page to navigate from (install ecom, providers or blog)").not.toBe("");
  await page.goto(entry);
  await page.waitForFunction(() => "__reactRouterDataRouter" in window);
  await stamp(page);
  // The router's own navigation (a module index's wrapper need not carry the page body's link
  // handler); every move after this one is a click on a link in A's or B's body.
  await page.evaluate(async (href) => {
    await (window as unknown as { __reactRouterDataRouter: { navigate(to: string): Promise<void> } })
      .__reactRouterDataRouter.navigate(href);
  }, `/${A}`);
  await expect(page.locator(`#${A}-here`)).toBeVisible();
  expect(await sameDocument(page), "the module page to A must be a client navigation for this test").toBe(true);
}

async function putPage(request: APIRequestContext, slug: string, html: string, js: string) {
  const existing = await request.get(`/api/pages/${slug}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug, title: slug, html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${slug}`, {
    data: { title: slug, html, js, scss: "", content_mode: "code", status: "published" },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

const COUNTING_SCRIPT = [
  "const w = window;",
  "w.__e2e0575Runs = (w.__e2e0575Runs || 0) + 1;",
  "document.addEventListener('e2e-0575-ping', () => { w.__e2e0575Pings = (w.__e2e0575Pings || 0) + 1; });",
].join("\n");

const runs = (page: Page) =>
  page.evaluate(() => (window as unknown as { __e2e0575Runs?: number }).__e2e0575Runs ?? 0);

// A value set on the window before a navigation and read after it: still there means the same
// document (a client navigation), gone means a new document (a full load).
async function stamp(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { __e2e0575Doc?: string }).__e2e0575Doc = "same";
  });
}
const sameDocument = (page: Page) =>
  page.evaluate(() => (window as unknown as { __e2e0575Doc?: string }).__e2e0575Doc === "same");

test.describe("BACKLOG-0575 — page scripts on client navigation", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(
      request,
      A,
      body(
        A,
        `<a id="to-b" href="/${B}">B</a> <a id="to-login" href="/login">Log in</a> <a id="to-wb" href="/workbench">Workbench</a>`,
      ),
      COUNTING_SCRIPT,
    );
    await putPage(request, B, body(B, `<a id="to-a" href="/${A}">A</a>`), "");
  });

  test("once per arrival: a revalidation runs nothing; away and back runs once more", async ({
    page,
  }) => {
    await enterA(page);
    await expect.poll(() => runs(page)).toBe(1);

    // A revalidation re-renders the same arrival (the case that re-ran the script before).
    await page.evaluate(async () => {
      const router = (window as unknown as { __reactRouterDataRouter: { revalidate(): Promise<void> } })
        .__reactRouterDataRouter;
      await router.revalidate();
    });
    await page.waitForTimeout(300);
    expect(await runs(page)).toBe(1);

    // Away and back: a new arrival, one more run, and the document listener once per run.
    await page.locator("#to-b").click();
    await expect(page.locator(`#${B}-here`)).toBeVisible();
    await page.goBack();
    await expect(page.locator(`#${A}-here`)).toBeVisible();
    expect(await sameDocument(page)).toBe(true);
    await expect.poll(() => runs(page)).toBe(2);
    await page.waitForTimeout(300);
    expect(await runs(page)).toBe(2);
    const pings = await page.evaluate(() => {
      document.dispatchEvent(new Event("e2e-0575-ping"));
      return (window as unknown as { __e2e0575Pings?: number }).__e2e0575Pings ?? 0;
    });
    expect(pings).toBe(2);
  });

  // /login as a visitor (a signed-in session is sent on to the Workbench), /workbench signed in.
  for (const [link, path, anonymous] of [
    ["#to-login", "/login", true],
    ["#to-wb", "/workbench", false],
  ] as const) {
    test(`after the script ran, ${path} is entered by a full document load`, async ({ page: signedIn, browser }) => {
      const context = anonymous ? await browser.newContext({ baseURL: test.info().project.use.baseURL, storageState: { cookies: [], origins: [] } }) : null;
      const page = context ? await context.newPage() : signedIn;
      await enterA(page);
      await expect.poll(() => runs(page)).toBe(1);

      await page.locator(link).click();
      await page.waitForURL((url) => url.pathname.startsWith(path));
      await page.waitForLoadState("load");
      expect(await sameDocument(page), `${path} shared a window with the author script`).toBe(false);
      expect(await runs(page)).toBe(0);
      await context?.close();
    });
  }

  // BACKLOG-0586: a BACK into the Workbench from a code page is a full load that keeps the history the visitor made.
  // The page before the Workbench, the Workbench, then A by a client navigation: back lands on a fresh Workbench, and
  // back again lands on the page before it (the blocked POP used to add an entry, so the second back returned to A).
  test("back into /workbench from a code page, then back again, leaves the visitor where they were", async ({ page }) => {
    await page.goto(`/${B}`);
    await expect(page.locator(`#${B}-here`)).toBeVisible();
    await page.goto("/workbench");
    await page.waitForFunction(() => "__reactRouterDataRouter" in window);
    await stamp(page);
    await page.evaluate(async (href) => {
      await (window as unknown as { __reactRouterDataRouter: { navigate(to: string): Promise<void> } })
        .__reactRouterDataRouter.navigate(href);
    }, `/${A}`);
    await expect(page.locator(`#${A}-here`)).toBeVisible();
    expect(await sameDocument(page), "the Workbench to A must be a client navigation for this test").toBe(true);
    await expect.poll(() => runs(page)).toBe(1);

    await page.goBack();
    await page.waitForURL((url) => url.pathname.startsWith("/workbench"));
    await page.waitForLoadState("load");
    // Polled through the load: a read that lands mid-navigation is not an answer.
    await expect
      .poll(() => sameDocument(page).catch(() => null), { message: "the Workbench shared a window with A's script" })
      .toBe(false);
    await page.waitForLoadState("load");
    expect(await runs(page)).toBe(0);

    await page.goBack();
    await page.waitForURL((url) => url.pathname === `/${B}`);
    await expect(page.locator(`#${B}-here`)).toBeVisible();
  });
});
