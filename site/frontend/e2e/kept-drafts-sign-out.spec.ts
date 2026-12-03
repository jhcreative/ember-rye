/**
 * BACKLOG-0462 AC-1 — a kept change belongs to the person who kept it.
 *
 * A kept change is a whole page body in sessionStorage, and it outlived a sign-out: on a shared
 * machine the next person signed in in the same tab was offered the last person's unsaved change
 * ("You have a change to this page that wasn't saved."). Now a chosen sign-out forgets every
 * kept draft, and a sign-in by anyone else clears them before the editor can offer one. The 401
 * bounce still keeps them for the same person (AC-FORMS01.14; session-expired.test.ts).
 *
 * The kept change is a real one, made the way 0456 makes it (page-changed.spec.ts AC-2): two
 * tabs on one page, A saves, B's save is refused and B's change is kept.
 *
 * This spec SIGNS IN through the form, so it is a session-destroying spec (session-specs.ts) and
 * runs in `chromium-session`, after everything that holds the shared admin token. It never uses
 * that token: its own context signs in first. Two sign-ins per test, inside the 5-per-60s limiter.
 * The "someone else" test needs the editor fixture account, which only a seeded instance has
 * (E2E_ROLES=1, tools/clienttest/seed-gate.sh).
 *
 * Hermetic (PQ-7): its own page, rewritten before each test.
 */
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { ROLE_ACCOUNTS, ROLE_PASSWORD } from "./role-state";

const EMAIL = process.env.E2E_ADMIN_EMAIL ?? "create@johnhiemstra.com";
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "Password1234!";
const SLUG = "e2e-0462-kept-drafts";
const LINE =
  "This page changed since you opened it. Reload to see the newer version. Your change is kept.";
const OFFER = "You have a change to this page that wasn't saved.";

test.use({ storageState: { cookies: [], origins: [] } });

const titleField = (page: Page) =>
  page.getByLabel("Page Title", { exact: true });

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/workbench/);
}

/** The fixture page, written through this context's own session. */
async function putPage(context: BrowserContext) {
  const request = context.request;
  const existing = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: {
        slug: SLUG,
        title: SLUG,
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
      },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${SLUG}`, {
    data: {
      title: "Original",
      html: "",
      js: "",
      scss: "",
      content_mode: "blocks",
      blocks: [{ type: "blockquote", quote: "Original block" }],
      status: "published",
    },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

/** Two tabs on the page; A saves, B's later change is refused and kept. Returns B. */
async function keepAChange(context: BrowserContext): Promise<Page> {
  const a = await context.newPage();
  const b = await context.newPage();
  for (const tab of [a, b]) {
    await tab.goto(`/workbench/${SLUG}`);
    await expect(titleField(tab)).toHaveValue("Original");
  }
  const aSaved = a.waitForResponse(
    (r) =>
      r.request().method() === "PUT" && r.url().includes(`/workbench/${SLUG}`),
  );
  await titleField(a).fill("A's title");
  expect((await aSaved).status()).toBe(200);
  await a.close();

  await b.bringToFront();
  await titleField(b).fill("B's unsaved title");
  await expect(b.getByRole("alert").filter({ hasText: LINE })).toBeVisible();
  expect(
    await keptDraftKeys(b),
    "B's change is kept before the sign-out",
  ).not.toHaveLength(0);
  return b;
}

const keptDraftKeys = (page: Page) =>
  page.evaluate(() =>
    Object.keys(window.sessionStorage).filter((k) =>
      k.startsWith("tlr:draft:"),
    ),
  );

test("a sign-out forgets the kept change: signing in again offers nothing", async ({
  browser,
}) => {
  const context = await browser.newContext();
  try {
    const first = await context.newPage();
    await signIn(first, EMAIL, PASSWORD);
    await putPage(context);
    await first.close();

    const b = await keepAChange(context);
    await b.getByRole("button", { name: "Sign out" }).click();
    await expect(b).toHaveURL(/\/login/);
    expect(await keptDraftKeys(b), "nothing kept after the sign-out").toEqual(
      [],
    );

    await signIn(b, EMAIL, PASSWORD);
    await b.goto(`/workbench/${SLUG}`);
    await expect(titleField(b)).toHaveValue("A's title");
    await expect(b.getByText(OFFER)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("a session that ends in someone else's sign-in: they are offered nothing", async ({
  browser,
}) => {
  test.skip(
    !process.env.E2E_ROLES,
    "needs the editor fixture account (E2E_ROLES=1 on a seeded instance)",
  );
  const context = await browser.newContext();
  try {
    const first = await context.newPage();
    await signIn(first, EMAIL, PASSWORD);
    await putPage(context);
    await first.close();

    const b = await keepAChange(context);
    // The session ends without a sign-out (expiry, revocation): the 401 path, which keeps the
    // drafts for whoever signs in next. Here that is someone else.
    await context.clearCookies();
    await b.goto(`/workbench/${SLUG}`);
    await expect(b).toHaveURL(/\/login/);
    await b.fill("#email", ROLE_ACCOUNTS.editor);
    await b.fill("#password", ROLE_PASSWORD);
    await b.getByRole("button", { name: /sign in/i }).click();
    await expect(b).toHaveURL(new RegExp(`/workbench/${SLUG}`));

    await expect(titleField(b)).toHaveValue("A's title");
    await expect(b.getByText(OFFER)).toHaveCount(0);
    expect(await keptDraftKeys(b)).toEqual([]);
  } finally {
    await context.close();
  }
});
