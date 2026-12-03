/**
 * v1.1.3 cold review #1 (BACKLOG-0456 × BACKLOG-0253) — after a post's first publish, the editor
 * still saves.
 *
 * A `+Post`'s first publish replaces its placeholder slug and the action answers a redirect.
 * React Router drops fetcher data on a redirect, so the 0456 guard never heard that save settle
 * and held every later edit in its queue: no Saved, no error, and the edits were lost on leaving.
 * Here: publish, follow to the title's address, edit the title, and the edit reaches the API;
 * then Undo that edit, and the title is the PUBLISHED one (second cold review #1).
 *
 * Third cold review #1: React Router drops a fetcher REDIRECT when a navigation starts during the
 * PUT, so a tab clicked while Publish was out left the editor saving to the dead placeholder
 * address. The save now answers the new slug as data and the editor follows it, on the tab the
 * author is on. Second test: hold the Publish PUT, click Content meanwhile, release, and the
 * editor ends at /<new slug>/content and its next edit reaches the API there.
 *
 * Fourth cold review #2: hold the ANSWER instead (the server has already renamed the post) and
 * click Content then. That tab navigation used to reload the editor's loader, which found no row
 * at the old slug and threw the author out to /workbench. Both holds run.
 *
 * The row is seeded through the API (as post-address-and-share-title.spec.ts does) so the spec
 * runs whatever modules are installed. Hermetic: every slug carries this run's stamp.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const STAMP = Date.now().toString(36).slice(-6);
const PLACEHOLDER = `untitled-post-e2e${STAMP}r`;
const TITLE = `Review one ${STAMP}`;
const DERIVED = `review-one-${STAMP}`;
const EDITED = `Review one, edited after publish ${STAMP}`;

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
  const slug = `e2e-pillar-${STAMP}r`;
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

test("after a first publish renames the post, the next edit is saved", async ({ page, request }) => {
  const pillar = await aPillar(request);
  const created = await request.post("/api/pages", {
    data: {
      slug: PLACEHOLDER,
      title: "Untitled post",
      html: "<p>A short post.</p>",
      js: "",
      scss: "",
      parent_slug: pillar,
      content_mode: "code",
    },
  });
  expect(created.status(), await created.text()).toBe(201);

  await page.goto(`/workbench/${PLACEHOLDER}`);
  const title = page.getByRole("textbox", { name: /Title$/ });
  await title.fill(TITLE);
  await title.blur();
  await page.getByRole("radio", { name: /^Publish/ }).click();
  await expect(page).toHaveURL(new RegExp(`/workbench/${DERIVED}$`), { timeout: 15_000 });

  // The edit after the redirect: on the lane before the fix this was queued forever.
  const saved = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${DERIVED}`),
  );
  await page.getByRole("textbox", { name: /Title$/ }).fill(EDITED);
  expect((await saved).status()).toBe(200);
  await expect
    .poll(
      async () => {
        const res = await request.get(`/api/pages/${pillar}/${DERIVED}?preview=1`);
        return res.ok() ? ((await res.json()) as { title: string }).title : `HTTP ${res.status()}`;
      },
      { message: "the edit made after the first publish reaches the API", timeout: 8_000 },
    )
    .toBe(EDITED);
  // And no false "page changed": the publish was this tab's own write.
  await expect(page.getByText(/This page changed since you opened it/)).toHaveCount(0);

  // Second cold review #1: the publish's redirect is settled like any save, so that save's
  // Undo goes back to the PUBLISHED title, not the placeholder title the post opened with.
  const undone = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${DERIVED}`),
  );
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  expect((await undone).status()).toBe(200);
  await expect(page.getByRole("textbox", { name: /Title$/ })).toHaveValue(TITLE);
  await expect
    .poll(
      async () => ((await (await request.get(`/api/pages/${pillar}/${DERIVED}?preview=1`)).json()) as { title: string }).title,
      { message: "Undo restores the published title, not the pre-publish one", timeout: 8_000 },
    )
    .toBe(TITLE);
});

/**
 * Hold the Publish PUT (the one carrying a status flip). `request`: before it reaches the server.
 * `answer`: the server commits the rename (`route.fetch`) and only the answer waits.
 * `held` resolves once the hold is in place; `release` lets it go.
 */
async function holdPublishPut(page: Page, mode: "request" | "answer") {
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
    if (mode === "request") {
      markHeld();
      await gate;
      return route.continue();
    }
    const response = await route.fetch(); // the server has renamed the post
    markHeld();
    await gate;
    return route.fulfill({ response });
  });
  return { held, release };
}

for (const mode of ["request", "answer"] as const) {
  test(`a tab clicked while the Publish ${mode} is held: the editor follows the rename, and saves there`, async ({
    page,
    request,
  }) => {
    const tag = mode === "request" ? "t" : "a";
    const placeholder = `untitled-post-e2e${STAMP}${tag}`;
    const title = `Review three ${tag} ${STAMP}`;
    const derived = `review-three-${tag}-${STAMP}`;
    const pillar = await aPillar(request);
    const created = await request.post("/api/pages", {
      data: { slug: placeholder, title: "Untitled post", html: "<p>A short post.</p>", js: "", scss: "", parent_slug: pillar, content_mode: "code" },
    });
    expect(created.status(), await created.text()).toBe(201);

    await page.goto(`/workbench/${placeholder}`);
    await page.getByRole("textbox", { name: /Title$/ }).fill(title);
    await page.getByRole("textbox", { name: /Title$/ }).blur();
    const hold = await holdPublishPut(page, mode);
    await page.getByRole("radio", { name: /^Publish/ }).click();
    await hold.held;
    // The author moves on while the answer is out: a GET navigation between this page's tabs.
    await page.getByRole("link", { name: "Content", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/workbench/${placeholder}/content$`));
    hold.release();

    // The answer is data: the editor follows to the new address, on the tab the author chose,
    // and never lands on /workbench.
    await expect(page).toHaveURL(new RegExp(`/workbench/${derived}/content$`), { timeout: 15_000 });

    // And it saves there: back to the Page tab, edit the title, and the API has it at the new slug.
    await page.getByRole("link", { name: "Page", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/workbench/${derived}$`));
    const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes(`/workbench/${derived}`));
    const edited = `${title}, edited after the tab click`;
    await page.getByRole("textbox", { name: /Title$/ }).fill(edited);
    expect((await saved).status()).toBe(200);
    await expect
      .poll(
        async () => {
          const res = await request.get(`/api/pages/${pillar}/${derived}?preview=1`);
          return res.ok() ? ((await res.json()) as { title: string }).title : `HTTP ${res.status()}`;
        },
        { message: "the edit after the tab click reaches the API at the new slug", timeout: 8_000 },
      )
      .toBe(edited);
    await expect(page.getByText(/Save failed/)).toHaveCount(0);
  });
}
