import { expect, test } from "@playwright/test";

// Login e2e — exercises the useForm engine + client-JSON submit in a real
// browser (ADR-0017): the controls, the honest 401, the cookie set server-side.
const EMAIL = process.env.E2E_ADMIN_EMAIL ?? "create@johnhiemstra.com";
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "Password1234!";

// This spec must start SIGNED OUT — it drives the sign-in flow itself, so it opts out of
// the suite-wide storageState (e2e/auth.setup.ts). Its own logins are few and stay well
// inside the backend's 5-per-60s login_limiter.
test.use({ storageState: { cookies: [], origins: [] } });

test("rejects bad credentials with an honest, uniform message", async ({ page }) => {
  await page.goto("/login");
  await page.fill("#email", EMAIL);
  await page.fill("#password", "definitely-wrong");
  await page.getByRole("button", { name: /sign in/i }).click();

  await expect(page.getByRole("alert")).toContainText(/invalid email or password/i);
  await expect(page).toHaveURL(/\/login/); // stayed put, no redirect
});

test("client validation blocks an obviously bad email before submit", async ({ page }) => {
  await page.goto("/login");
  await page.fill("#email", "not-an-email");
  // The engine is touched-on-blur; moving focus to the password surfaces the error.
  await page.locator("#password").click();
  await page.fill("#password", "whatever");
  // Disable-until-valid (FORMS-02): the submit never offers to send an invalid form,
  // so there is no click to make — the button stays disabled and the field shows why.
  await expect(page.getByRole("button", { name: /sign in/i })).toBeDisabled();
  await expect(page.locator("#email-error")).toContainText(/valid email/i);
  await expect(page).toHaveURL(/\/login/);
});

test("logs in with valid credentials and sets both cookies", async ({ page }) => {
  await page.goto("/login");
  await page.fill("#email", EMAIL);
  await page.fill("#password", PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();

  await expect(page).toHaveURL(/\/workbench/);

  const cookies = await page.context().cookies();
  const session = cookies.find((c) => c.name === "tailor_session");
  const expires = cookies.find((c) => c.name === "tailor_session_expires");

  // The token cookie is HttpOnly (C-7); the companion expiry is readable.
  expect(session?.httpOnly).toBe(true);
  expect(expires).toBeTruthy();
  expect(expires?.httpOnly).toBe(false);
  expect(Number(expires?.value)).toBeGreaterThan(Date.now());
});
