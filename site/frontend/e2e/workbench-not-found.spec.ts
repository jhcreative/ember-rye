/**
 * BACKLOG-0450 AC-5 — a Workbench "Page not found" is a styled Workbench page, and a browser
 * that opens a `.data` URL lands on the page it is the data for.
 *
 * John, rockstarblends.com, v1.1.2 (2026-10-22): signed in, the address bar read
 * `/workbench/<slug>/content.data` and the page drew the public 404 inside the Workbench chrome,
 * with three Tailor stitches filling the window. Both tests are red on v1.1.2.
 *
 * Signed in (the default project's admin session). `about` is a page every instance scaffolds.
 */
import { test, expect } from "@playwright/test";

test.describe("BACKLOG-0450 — the Workbench not-found and the .data guard", () => {
  test("opening a .data URL directly lands on the Content tab (AC-3)", async ({ page, request }) => {
    // The wire first: a top-level navigation answers 302 to the page, query kept.
    const res = await request.get("/workbench/about/content.data?e2e=1", {
      maxRedirects: 0,
      headers: { "Sec-Fetch-Mode": "navigate", Accept: "text/html" },
    });
    expect(res.status()).toBe(302);
    expect(res.headers()["location"]).toBe("/workbench/about/content?e2e=1");

    // React Router's own data fetch is untouched.
    const data = await request.get("/workbench/about/content.data", {
      maxRedirects: 0,
      headers: { "Sec-Fetch-Mode": "cors", Accept: "*/*" },
    });
    expect(data.status()).not.toBe(302);

    await page.goto("/workbench/about/content.data");
    await expect(page).toHaveURL(/\/workbench\/about\/content$/);
    await expect(page.getByRole("link", { name: "Content", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  test("an address no Workbench route claims is a styled Workbench page (AC-1, AC-2)", async ({
    page,
  }) => {
    const res = await page.goto("/workbench/about/no-such-tab");
    expect(res?.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1, name: "Nothing here" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to the Workbench" })).toHaveAttribute(
      "href",
      "/workbench",
    );
    // The mark is at footer size, not the window's.
    const mark = page.locator(".tlr-workbench-footer-mark");
    await expect(mark).toBeVisible();
    const box = await mark.boundingBox();
    expect(box?.height ?? 999).toBeLessThan(24);
    // workbench.scss loaded: its admin stub has a max width the public sheet never sets.
    const stub = page.locator(".tlr-admin-stub");
    await expect(stub).toHaveCSS("max-width", "672px");
  });
});
