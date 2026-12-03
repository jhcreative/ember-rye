import { expect, test as setup } from "@playwright/test";

/**
 * ONE login for the whole suite.
 *
 * Why this file exists: every spec used to call its own `login()` from `beforeEach`,
 * so the 86-test suite performed ~98 logins. The backend's `login_limiter` allows
 * 5 per 60 seconds, so from the sixth login onward every attempt 429s. Each spec's
 * login helper then retried 3× at a 15s timeout, so a rate-limited test burned ~45s
 * before failing — a 12-test spec spent nine minutes doing nothing but being refused.
 * The job hit its 18-minute cap around test 10 of 86 and was cancelled, which is why
 * the React e2e had never once completed in CI.
 *
 * The fix is to authenticate once here and hand every spec the resulting cookies via
 * Playwright's `storageState` (wired in playwright.config.ts). One login for the whole
 * run: comfortably inside the limiter, and it removes a multi-second sign-in preamble
 * from all 86 tests.
 *
 * Specs that must start signed OUT — `login.spec.ts` (it tests signing in) and
 * `sliding-session.spec.ts` (it drives session expiry/renew deliberately) — opt out
 * with `test.use({ storageState: { cookies: [], origins: [] } })`.
 */

const EMAIL = process.env.E2E_ADMIN_EMAIL ?? "create@johnhiemstra.com";
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "Password1234!";

// The constant lives in a TEST-FREE module: importing from a file that defines a test
// registers that test into the importer's project. Re-exported for existing callers.
export { ADMIN_STATE } from "./admin-state";
import { ADMIN_STATE } from "./admin-state";

setup("authenticate once and persist the admin session", async ({ page }) => {
  await page.goto("/login");
  await page.fill("#email", EMAIL);
  await page.fill("#password", PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();

  // Generous: this is a cold stack (the instance has just come up under docker) and it
  // runs exactly once, so waiting here is cheap insurance against a slow first render.
  // If THIS fails the whole run fails fast with an honest reason, which is the point —
  // previously a broken login surfaced as 86 unrelated timeouts.
  await expect(page).toHaveURL(/\/workbench/, { timeout: 60_000 });

  await page.context().storageState({ path: ADMIN_STATE });
});
