import { expect, test, type Page } from "@playwright/test";

// PORT-04 — PP-14 instance e2e (Jen).
//
// The backend suite proves the sealed container, the role gate, the re-auth, the limiter
// and the audit rows exhaustively, and it proves them against SQLite. What it cannot see
// is any of this:
//
//   * whether the submit is actually DISABLED in the DOM until the form is coherent
//     (FORMS-02) — a `disabled` computed from state is only true if the state is right,
//     and that is runtime behaviour;
//   * whether showing a field error MOVES anything (PQ-12) — measured, not eyeballed;
//   * whether a real browser, over the real Caddy → backend path, receives bytes it can
//     save, sealed, with the password the operator actually typed.
//
// The last one is the whole story: the artifact that lands in a Downloads folder must not
// be a plaintext hash dump. Asserted on the downloaded FILE, not on a response object.

const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "Password1234!";
const PASSPHRASE = "correct-horse-battery-staple";
const MAGIC = "TAILOR-SEALED-EXPORT-v1";

test.use({ video: "on" });

// Export is the last tab of the Site tab's secondary row (John, 2026-09-18) — it replaced the
// saddle-stitch SeamBand (UI-01) that slid in from the right. What the seam guaranteed still
// holds and is still asserted below: Export is never in the reading path of a routine Site
// edit (a fresh visit to /workbench/site lands on Brand, and the export form is not in the
// document at all), and reaching it is one deliberate gesture — a tab, by keyboard or mouse.
async function openExport(page: Page) {
  // BACKLOG-0091: the panel title reads "Export", not "Export this site".
  await page.getByRole("navigation", { name: "Site sections" }).getByRole("link", { name: "Export" }).click();
  await expect(page).toHaveURL(/\/workbench\/site\/export$/);
  await expect(page.getByRole("heading", { name: "Export" })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/workbench/site");
  await openExport(page);
});

// UI-01 AC-1/AC-3, re-stated for the tab row — Export is OUT OF THE READING PATH on a first
// visit. Under the seam this was "the band is only its spine and its body is inert"; under the
// tab row it is stronger: /workbench/site lands on Brand and the export form does not exist
// in the document until the Export tab is chosen. Asserted on a fresh context so no earlier
// test's navigation is what makes it pass (PQ-7).
test("the export form is out of reach on a first visit to Site, and one tab away", async ({
  browser,
}) => {
  const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
  const page = await context.newPage();
  await page.goto("/workbench/site");

  // The row is there, and it names what it opens.
  const row = page.getByRole("navigation", { name: "Site sections" });
  await expect(row.getByRole("link", { name: "Export" })).toBeVisible();

  // Nothing of the export form is in the document — not clipped, not inert: absent.
  await expect(page.getByRole("heading", { name: "Export" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Export/ })).toHaveCount(0);

  // The keyboard path opens it (the half of PQ-10 a mouse-only test never touches).
  await row.getByRole("link", { name: "Export" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/workbench\/site\/export$/);
  await expect(page.getByRole("heading", { name: "Export" })).toBeVisible();
  await context.close();
});

test("the submit is disabled until the form is coherent, and mismatches are named", async ({
  page,
}) => {
  const button = page.getByRole("button", { name: "Download export" });

  // Nothing typed: a submit must never offer to send an empty form (FORMS-02).
  await expect(button).toBeDisabled();

  await page.fill("#export-password", PASSWORD);
  await expect(button).toBeDisabled();

  // A passphrase under the floor is not enough, and says why.
  await page.fill("#export-passphrase", "short");
  await page.locator("#export-passphrase").blur();
  await expect(page.getByText("Use at least 12 characters.")).toBeVisible();
  await expect(button).toBeDisabled();

  // Long enough, but unconfirmed.
  await page.fill("#export-passphrase", PASSPHRASE);
  await expect(button).toBeDisabled();

  // Confirmed WRONG — the case that would otherwise produce a permanently unopenable
  // file, which is exactly why the field exists.
  await page.fill("#export-passphrase-confirm", `${PASSPHRASE}-typo`);
  await expect(page.getByText("The two passphrases do not match.")).toBeVisible();
  await expect(button).toBeDisabled();

  await page.fill("#export-passphrase-confirm", PASSPHRASE);
  await expect(page.getByText("The two passphrases do not match.")).toBeHidden();
  await expect(button).toBeEnabled();
});

test("a field error does not move the submit button (PQ-12)", async ({ page }) => {
  const button = page.getByRole("button", { name: "Download export" });
  await page.fill("#export-password", PASSWORD);
  await page.fill("#export-passphrase", PASSPHRASE);
  await page.fill("#export-passphrase-confirm", PASSPHRASE);
  await expect(button).toBeEnabled();

  const before = await button.boundingBox();

  // Introduce the mismatch error between the field and the button.
  await page.fill("#export-passphrase-confirm", "definitely-different");
  await expect(page.getByText("The two passphrases do not match.")).toBeVisible();

  const after = await button.boundingBox();
  expect(before).not.toBeNull();
  expect(after).not.toBeNull();
  // Field messages are absolutely positioned, so the button must not shift under the
  // cursor as the message appears. Measured — "it looks fine" is not evidence.
  expect(after!.y).toBeCloseTo(before!.y, 0);
});

test("a wrong password is refused honestly and downloads nothing", async ({ page }) => {
  await page.fill("#export-password", "not-the-real-password");
  await page.fill("#export-passphrase", PASSPHRASE);
  await page.fill("#export-passphrase-confirm", PASSPHRASE);

  let downloadStarted = false;
  page.on("download", () => {
    downloadStarted = true;
  });

  await page.getByRole("button", { name: "Download export" }).click();

  await expect(page.getByRole("alert")).toContainText("That password is not correct");
  expect(downloadStarted).toBe(false);
});

test("an admin downloads a real, sealed archive", async ({ page }) => {
  await page.fill("#export-password", PASSWORD);
  await page.fill("#export-passphrase", PASSPHRASE);
  await page.fill("#export-passphrase-confirm", PASSPHRASE);

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download export" }).click(),
  ]);

  expect(download.suggestedFilename()).toMatch(/\.tar\.gz\.tailor$/);

  const path = await download.path();
  expect(path).toBeTruthy();
  const { readFileSync } = await import("node:fs");
  const bytes = readFileSync(path!);

  // It IS our format...
  expect(bytes.subarray(0, MAGIC.length).toString()).toBe(MAGIC);
  // ...and it is NOT readable. A bcrypt hash starts `$2b$`, and every user's is in
  // there — in the clear this file would be an offline cracking corpus.
  expect(bytes.includes(Buffer.from("$2b$"))).toBe(false);
  // Nor is the page content sitting in it as plaintext.
  expect(bytes.includes(Buffer.from("export.json"))).toBe(false);
  expect(bytes.length).toBeGreaterThan(200);

  // The success line reports what actually happened, with a real size.
  const status = page.getByRole("status");
  await expect(status).toContainText("Saved");
  await expect(status).not.toContainText("NaN");

  // The secrets do not linger in the DOM once they have done their job.
  await expect(page.locator("#export-password")).toHaveValue("");
  await expect(page.locator("#export-passphrase")).toHaveValue("");
  await expect(page.locator("#export-passphrase-confirm")).toHaveValue("");
});

// UI-03 — the Site tab's left gutter, and the durable half of that fix.
//
// This is a CSS defect, and CSS is the one layer this repo cannot unit-test: vitest here is
// node-only and `.test.ts` only, so a rule that silently stops applying is invisible until a
// browser renders it. That is exactly how UI-01 removed this gutter — the tab-panel rule keyed
// its `:has()` on `.tlr-media-split`, so putting a SeamBand on the Site tab matched a rule
// written for Images, and the Brand column ran flush against the browser edge.
//
// Since v0.9.83 item 4 (2026-09-20) NO tab surrenders the gutter: the Images tab is one pane of
// secondary tabs again and the bleed rule is gone with the seam layout. So the assertion is
// now the simpler one — Site, Page and Images all carry the same gutter and the same panel
// scroll — and the old second half (Images bleeds) is asserted in its new form: it does not.
test("UI-03: the Site tab keeps the admin gutter — and so does Images", async ({ page }) => {
  const panelPadding = async (path: string) => {
    await page.goto(path);
    const panel = page.locator(".tlr-admin-tabpanel").first();
    await expect(panel).toBeVisible();
    return panel.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { left: cs.paddingLeft, right: cs.paddingRight, overflow: cs.overflow };
    });
  };

  // Site matches the ordinary config tabs. Compared against a SIBLING rather than against a
  // hardcoded "24px", because the gutter token differs by viewport (PQ-16) and a literal here
  // would pin the assertion to whichever width CI happened to run at.
  const site = await panelPadding("/workbench/site");
  const page_ = await panelPadding("/workbench/home");
  expect(site.left).toBe(page_.left);
  expect(site.left).not.toBe("0px");
  expect(site.overflow).toBe(page_.overflow);

  // Images keeps the gutter too now — one pane under a sticky bar, scrolling in the panel.
  const media = await panelPadding("/workbench/home/media");
  expect(media.left).toBe(page_.left);
  expect(media.overflow).toBe(page_.overflow);
  await expect(page.locator(".tlr-media-split")).toHaveCount(0);

  // Site carries no split at all (its Export is a tab, not a SeamBand — John, 2026-09-18).
  await page.goto("/workbench/site/export");
  await expect(page.locator(".tlr-media-split")).toHaveCount(0);
});
