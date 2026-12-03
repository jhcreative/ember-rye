import { expect, test as setup } from "@playwright/test";

import { ROLE_ACCOUNTS, ROLE_PASSWORD, ROLE_STATE } from "./role-state";

// ONE sign-in per role for the role suites (BACKLOG-0296), the way auth.setup.ts signs the admin
// in once. `UserSession.sub` is the primary key, one session per user, so a second sign-in as the
// same account would supersede the first; each role signs in here and nowhere else.
//
// Through the API, not the login form: the form is the login spec's subject, and the session
// guard (e2e-session-guard.test.ts) keeps form sign-ins in the session-destroying project. The
// accounts exist only on a seeded instance (tools/clienttest/seed-gate.sh → seed_roles.py); a
// cold instance can't make one, because activation is by emailed reset.

for (const [role, email] of Object.entries(ROLE_ACCOUNTS) as [
  keyof typeof ROLE_ACCOUNTS,
  string,
][]) {
  setup(`sign in once as the ${role} fixture`, async ({ page, baseURL }) => {
    const res = await page.request.post("/api/auth/login", {
      data: { email, password: ROLE_PASSWORD },
      headers: { Origin: new URL(baseURL!).origin },
    });
    expect(
      res.status(),
      `${email} signs in — run tools/clienttest/seed-gate.sh on this instance`,
    ).toBe(200);
    await page.goto("/workbench");
    await expect(page).toHaveURL(/\/workbench\/content$/);
    await page.context().storageState({ path: ROLE_STATE[role] });
  });
}
