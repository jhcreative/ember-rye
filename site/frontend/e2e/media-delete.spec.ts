// BACKLOG-0198 — an upload can be deleted, and only when nothing names it. API-driven
// (the walk and the refusal are the contract; the Images tab paints what `in-use` says),
// plus one look at the tab: the free upload offers Delete, the attached one says "In use".

import { expect, test } from "@playwright/test";

import { solidPng } from "./png";

const PAGE_SLUG = "about"; // a fixture slug (fixtures.setup.ts owns and rewrites it)
const FREE = `delete-me-${Date.now()}.png`;
const USED = `keep-me-${Date.now()}.png`;

test.describe.serial("BACKLOG-0198 — delete an upload", () => {
  let freeId = "";
  let usedId = "";
  let pageId = "";

  test("upload two; attach one to a page", async ({ request }) => {
    for (const [name, into] of [
      [FREE, "free"],
      [USED, "used"],
    ] as const) {
      const res = await request.post("/api/media", {
        multipart: {
          file: {
            name,
            mimeType: "image/png",
            buffer: solidPng(64, 64, [200, 40, 40]),
          },
          name,
        },
      });
      expect(res.status(), await res.text()).toBe(201);
      const id = (await res.json()).id as string;
      if (into === "free") freeId = id;
      else usedId = id;
    }
    const page = await request.get(`/api/pages/${PAGE_SLUG}`);
    expect(page.ok()).toBe(true);
    pageId = (await page.json()).id;
    const attach = await request.post(`/api/media/by-page/${pageId}`, {
      data: { media_id: usedId },
    });
    expect(attach.status(), await attach.text()).toBe(201);
  });

  test("in-use names the attached one and not the free one", async ({
    request,
  }) => {
    const res = await request.get("/api/media/in-use");
    expect(res.ok()).toBe(true);
    const index = (await res.json()) as Record<
      string,
      Array<{ kind: string; href: string | null }>
    >;
    expect(index[freeId]).toBeUndefined();
    expect(index[usedId]?.map((r) => r.kind)).toContain("page_link");
    expect(index[usedId]?.[0]?.href).toBe(`/workbench/${PAGE_SLUG}/media`);
  });

  test("the Images tab offers Delete on the free upload and says In use on the other", async ({
    page,
  }) => {
    await page.goto(`/workbench/${PAGE_SLUG}/media/images`);
    // By id: the ImagePicker's own (hidden) search box shares the "Search images" label.
    await page.locator("#tlr-images-search").fill("-me-");
    await expect(
      page.getByRole("button", { name: `Delete ${FREE}` }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: `Delete ${USED}` }),
    ).toHaveCount(0);
    const usedCard = page.locator("li", { hasText: USED });
    await expect(usedCard.getByText(/In use: 1 place/)).toBeVisible();
    // Delete through the UI: confirm, and the card is gone without a reload.
    await page.getByRole("button", { name: `Delete ${FREE}` }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.locator("li", { hasText: FREE })).toHaveCount(0);
  });

  test("gone means gone; the attached one refuses and names the page", async ({
    request,
  }) => {
    expect((await request.get(`/api/media/${freeId}.png`)).status()).toBe(404);
    expect((await request.delete(`/api/media/${freeId}`)).status()).toBe(404);
    const refused = await request.delete(`/api/media/${usedId}`);
    expect(refused.status()).toBe(409);
    const body = await refused.json();
    expect(body.error.code).toBe("MEDIA_IN_USE");
    expect(body.error.details.referrers[0].kind).toBe("page_link");
    // Unpick, then it goes.
    expect(
      (await request.delete(`/api/media/by-page/${pageId}/${usedId}`)).status(),
    ).toBe(204);
    expect((await request.delete(`/api/media/${usedId}`)).status()).toBe(204);
  });
});
