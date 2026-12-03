import { expect, request as playwrightRequest, test } from "@playwright/test";

import { ADMIN_STATE } from "./admin-state";
import { roleOfProject } from "./role-state";

// BACKLOG-0441 — setting or changing a Signup block's own list needs the editor role.
//
// Runs in each role project (as-admin, as-editor, as-author). The page is the AUTHOR's own (an
// author may edit only their own pages), and an admin points its signup block at a list, as an
// editor would for the wholesale page. Then the role looking either gets the list control or
// sees the list read-only, and the API agrees: an author's save that keeps the list is 200, one
// that changes it is 403 CONTENT_PRIVILEGE.
//
// Module surface: it lives with the email module, so it is vendored only where the Signup block
// exists, and needs no skip for an instance without it.

const LIST = "e2e0441wholesale";

function body(title: string, listRef: string) {
  return {
    title,
    html: "",
    js: "",
    scss: "",
    content_mode: "blocks",
    blocks: [{ type: "signup", title: "Get the catalog", list_ref: listRef }],
  };
}

test.describe("BACKLOG-0441 — a signup block's list is editor-tier", () => {
  test("the role sees the control it may use, and the API agrees", async ({
    page,
    request,
  }, info) => {
    const role = roleOfProject(info.project.name);
    const slug = `e2e-0441-${role}`;

    // The page belongs to whoever is looking; created once, re-pointed by an admin every run.
    // A full create body: a partial one is a 422 VALIDATION error, which this used to accept as
    // "already exists", so the page was never made and the admin's PUT below 404'd. Only a
    // DUPLICATE_SLUG (an earlier run's page) counts as already there.
    const created = await request.post("/api/pages", {
      data: { slug, title: "Wholesale 0441", html: "", js: "", scss: "", nav_area: "private" },
    });
    if (created.status() !== 201) {
      expect(created.status(), await created.text()).toBe(422);
      expect((await created.json()).error.code).toBe("DUPLICATE_SLUG");
    }
    const admin = await playwrightRequest.newContext({
      baseURL: info.project.use.baseURL,
      storageState: ADMIN_STATE,
      ignoreHTTPSErrors: true,
    });
    const seeded = await admin.put(`/api/pages/${slug}`, { data: body("Wholesale 0441", LIST) });
    expect(seeded.status(), await seeded.text()).toBe(200);
    await admin.dispose();

    await page.goto(`/workbench/${slug}/content`);
    if (role === "author") {
      await expect(page.getByText("Signup list", { exact: true })).toBeVisible();
      await expect(page.getByText(LIST, { exact: true })).toBeVisible();
      await expect(page.getByLabel("Form or list id")).toHaveCount(0);
    } else {
      await expect(page.getByText("Signup list", { exact: true })).toHaveCount(0);
    }

    const kept = await request.put(`/api/pages/${slug}`, { data: body("Wholesale 0441 v2", LIST) });
    expect(kept.status(), await kept.text()).toBe(200);
    const changed = await request.put(`/api/pages/${slug}`, {
      data: body("Wholesale 0441 v3", "e2e0441other"),
    });
    if (role === "author") {
      expect(changed.status()).toBe(403);
      expect((await changed.json()).error.code).toBe("CONTENT_PRIVILEGE");
    } else {
      expect(changed.status(), await changed.text()).toBe(200);
    }
  });
});
