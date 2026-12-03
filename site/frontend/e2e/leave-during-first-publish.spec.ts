/**
 * BACKLOG-0460 AC-2 — leaving the editor while a post's first publish is out does not lose the
 * last edit.
 *
 * A `+Post`'s first publish renames it (BACKLOG-0253). If the author leaves the editor while that
 * PUT is out, the editor unmounts: the save-on-leave edit queued behind the publish died with it,
 * and its draft sat under `editor:<placeholder>`, an address never opened again. Now the edit is
 * kept, filed under the page's id, and offered when the post is next opened at its new address.
 *
 * Here: publish, hold the ANSWER (the server has renamed the post), edit the title, leave to the
 * Pages list, release, reopen the post at its new slug: the edit is offered, and Restore saves
 * it. Red on the lane before 0460: nothing is offered and the title is the published one.
 *
 * The row is seeded through the API (as first-publish-then-edit.spec.ts does). Hermetic: every
 * slug carries this run's stamp. Written for the Tier 3 run.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const STAMP = Date.now().toString(36).slice(-6);
const PLACEHOLDER = `untitled-post-e2e${STAMP}l`;
const TITLE = `Leaving early ${STAMP}`;
const DERIVED = `leaving-early-${STAMP}`;
const EDITED = `Leaving early, the last edit ${STAMP}`;

/** A pillar to hang the post off: an existing published header pillar, else our own. */
async function aPillar(request: APIRequestContext): Promise<string> {
  const list = await request.get("/api/pages");
  expect(list.ok()).toBeTruthy();
  const pages = (await list.json()) as {
    slug: string;
    parent_slug: string | null;
    nav_area: string;
    is_home: boolean;
    status: string;
    module_key?: string | null;
  }[];
  const found = pages.find(
    (p) => p.parent_slug === null && p.nav_area === "header" && !p.is_home && p.status === "published" && !p.module_key,
  );
  if (found) return found.slug;
  const slug = `e2e-pillar-${STAMP}l`;
  const created = await request.post("/api/pages", {
    data: { slug, title: "E2E Pillar", html: "<p>x</p>", js: "", scss: "", nav_area: "header", content_mode: "code" },
  });
  expect(created.status(), await created.text()).toBe(201);
  const pub = await request.put(`/api/pages/${slug}`, {
    data: { title: "E2E Pillar", html: "<p>x</p>", js: "", scss: "", content_mode: "code", status: "published" },
  });
  expect(pub.ok(), await pub.text()).toBeTruthy();
  return slug;
}

/** The server commits the Publish PUT; its ANSWER waits until released. */
async function holdPublishAnswer(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let markHeld!: () => void;
  const held = new Promise<void>((r) => (markHeld = r));
  let holding = true;
  await page.route("**/workbench/**", async (route) => {
    const req = route.request();
    if (!(holding && req.method() === "PUT" && (req.postData() ?? "").includes('"status":"published"'))) {
      return route.continue();
    }
    holding = false;
    const response = await route.fetch();
    markHeld();
    await gate;
    return route.fulfill({ response }).catch(() => undefined); // the editor may be gone by now
  });
  return { held, release };
}

test("an edit made while the first publish is out, then leaving, is offered at the new address", async ({
  page,
  request,
}) => {
  const pillar = await aPillar(request);
  const created = await request.post("/api/pages", {
    data: { slug: PLACEHOLDER, title: "Untitled post", html: "<p>A short post.</p>", js: "", scss: "", parent_slug: pillar, content_mode: "code" },
  });
  expect(created.status(), await created.text()).toBe(201);

  await page.goto(`/workbench/${PLACEHOLDER}`);
  const title = page.getByRole("textbox", { name: /Title$/ });
  await title.fill(TITLE);
  await title.blur();
  const hold = await holdPublishAnswer(page);
  await page.getByRole("radio", { name: /^Publish/ }).click();
  await hold.held; // the post is renamed on the server; the editor has not heard yet

  // The last edit, then straight out: save-on-leave queues it behind the publish.
  await title.fill(EDITED);
  // Out of the editor by its breadcrumb, "All pages" (→ /workbench), so the editor unmounts. The editor's own
  // "Page sections" (Page · Content · Images · Feeds) are tabs INSIDE it and would not leave (Tier 3, 2026-10-23).
  await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "All pages", exact: true }).click();
  await expect(page).not.toHaveURL(new RegExp(`/workbench/${PLACEHOLDER}`));
  hold.release();

  // Reopen the post at the address it ended up at.
  await page.goto(`/workbench/${DERIVED}`);
  await expect(page.getByRole("textbox", { name: /Title$/ })).toHaveValue(TITLE); // nothing restored unasked
  await expect(
    page.getByRole("status").filter({ hasText: "You have a change to this page that wasn't saved." }),
  ).toBeVisible();

  // Restore is the author's choice; then the edit saves at the new address.
  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${DERIVED}`));
  await page.getByRole("button", { name: "Restore my change" }).click();
  expect((await saved).status()).toBe(200);
  await expect
    .poll(
      async () => {
        const res = await request.get(`/api/pages/${pillar}/${DERIVED}?preview=1`);
        return res.ok() ? ((await res.json()) as { title: string }).title : `HTTP ${res.status()}`;
      },
      { message: "the edit made before leaving reaches the API at the new slug", timeout: 8_000 },
    )
    .toBe(EDITED);
});
