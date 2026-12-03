/**
 * BACKLOG-0456 AC-5 (e2e half) — a stale editor tab must not save over newer content.
 *
 * Found on rockstarblends.com (2026-10-22): a Workbench tab loaded before a scripted write saved
 * its one-block gallery over twelve newer blocks, under a 200, and nobody was told. Red on
 * v1.1.2, where B's save silently wins.
 *
 *   AC-2 — two editors open one page; A saves, then B saves. B is refused, shows ONE line with its
 *          change kept, and A's content is intact. After B reloads, the kept change is offered,
 *          not restored.
 *   AC-3 — an open tab that regains focus after someone else's save shows the line before the
 *          author types.
 *
 * Hermetic (PQ-7): its own page, rewritten before each test.
 */
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";

const SLUG = "e2e-0456-page-changed";
const LINE =
  "This page changed since you opened it. Reload to see the newer version. Your change is kept.";

const quote = (q: string) => ({ type: "blockquote", quote: q });

/** Write the fixture page: blocks plus a title. No base_updated_at, on purpose: this is the
 *  unguarded script path, and the fixture is the last word. */
async function putPage(request: APIRequestContext, title: string, blocks: unknown[]) {
  const existing = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: SLUG, html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${SLUG}`, {
    data: { title, html: "", js: "", scss: "", content_mode: "blocks", blocks, status: "published" },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

/** The stored page (the truth, not either tab's screen). */
async function stored(request: APIRequestContext): Promise<{ title: string; quotes: string[] }> {
  const res = await request.get(`/api/pages/${SLUG}?preview=1`);
  expect(res.ok()).toBeTruthy();
  const page = (await res.json()) as { title: string; blocks: { type: string; quote?: string }[] };
  return { title: page.title, quotes: page.blocks.filter((b) => b.type === "blockquote").map((b) => b.quote ?? "") };
}

/** Resolve on the editor's own save PUT answering (the RR action relays it to /api/pages). */
function nextSave(page: Page) {
  return page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${SLUG}`));
}

const titleField = (page: Page) => page.getByLabel("Page Title", { exact: true });

/** One editor, in its own browser context, on the Page tab (the bare address, where the title
 *  field is; `/content` is the block stack). A title edit is the smallest change that is sure
 *  to autosave, and both tabs send the whole body, blocks included, on every save. */
async function editor(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ storageState: ADMIN_STATE });
  const page = await context.newPage();
  await page.goto(`/workbench/${SLUG}`);
  await expect(titleField(page)).toHaveValue("Original");
  return page;
}

test.beforeEach(async ({ request }) => {
  await putPage(request, "Original", [quote("Original block"), quote("Second block")]);
});

test("AC-2: A saves, then B saves — B is told, keeps its change, and A's content stands", async ({
  browser,
  request,
}) => {
  const a = await editor(browser);
  const b = await editor(browser); // loaded BEFORE A's save: B's base is the old version
  try {
    // A changes the title; its autosave lands.
    const aSaved = nextSave(a);
    await titleField(a).fill("A's title");
    expect((await aSaved).status()).toBe(200);
    await expect.poll(async () => (await stored(request)).title).toBe("A's title");

    // B, on the old copy, makes its own change. Either its save is refused (409) or its focus
    // check (AC-3) caught the move first; both must end in the line, never in a write.
    await b.bringToFront();
    await titleField(b).fill("B's title");
    await expect(b.getByRole("alert").filter({ hasText: LINE })).toBeVisible();
    await expect(b.getByText(LINE)).toHaveCount(1); // exactly one line

    // A's content intact: B's stale copy never reached the page.
    await b.waitForTimeout(1500); // past B's 900 ms autosave debounce
    expect(await stored(request)).toEqual({ title: "A's title", quotes: ["Original block", "Second block"] });

    // B's change is kept in the browser...
    // Kept under the page's id (BACKLOG-0460), so a change of address cannot strand it.
    const { id } = (await (await request.get(`/api/pages/${SLUG}?preview=1`)).json()) as { id: string };
    const kept = await b.evaluate((key) => window.sessionStorage.getItem(key), `tlr:draft:page-changed:${id}`);
    expect(kept, "B's change is kept").toContain("B's title");

    // ...and after the reload it is OFFERED, not restored: B now shows A's version.
    await b.getByRole("button", { name: "Reload", exact: true }).click();
    await expect(titleField(b)).toHaveValue("A's title");
    await expect(b.getByRole("status").filter({ hasText: "You have a change to this page that wasn't saved." })).toBeVisible();
    await expect(b.getByRole("button", { name: "Restore my change" })).toBeVisible();
    await b.waitForTimeout(1500);
    expect((await stored(request)).title).toBe("A's title"); // the offer wrote nothing

    // Restoring is the author's choice, and only then does B's copy go out.
    const bSaved = nextSave(b);
    await b.getByRole("button", { name: "Restore my change" }).click();
    expect((await bSaved).status()).toBe(200);
    await expect.poll(async () => (await stored(request)).title).toBe("B's title");
  } finally {
    await a.context().close();
    await b.context().close();
  }
});

test("AC-3: a tab regaining focus after someone else's save shows the line before typing", async ({
  browser,
  request,
}) => {
  const b = await editor(browser);
  try {
    await putPage(request, "Theirs", [quote("Original block"), quote("Second block"), quote("Theirs")]);
    await b.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(b.getByRole("alert").filter({ hasText: LINE })).toBeVisible();
    expect((await stored(request)).title).toBe("Theirs");
  } finally {
    await b.context().close();
  }
});
