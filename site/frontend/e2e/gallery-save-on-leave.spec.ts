import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import { settle } from "./workbench-walk";

// BACKLOG-0264: gallery edits are never silently lost.
//
// `SiteGalleriesForm` saves through a 900 ms debounce. Two ways it dropped an author's words:
//   (a) LEAVING within 900 ms of typing: the effect's cleanup cleared the timer, so the save
//       never went.
//   (b) TYPING WHILE A SAVE WAS IN FLIGHT: on success the form took the values on screen *now*
//       as its new baseline, so the newer edit was marked clean without ever being sent.
// Both are reproduced here against the real stack, and the truth is read back from
// /api/site-settings, where the registry is stored. What the form shows proves nothing.

const GALLERY = "e2e-save-leave";
const TITLE = "Save Leave";

const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGM8UaHBwMDAxAAGABGqAWwlOJ85AAAAAElFTkSuQmCC",
  "base64",
);

async function provision(request: APIRequestContext): Promise<void> {
  const up = await request.post("/api/media", {
    multipart: {
      file: {
        name: "e2e-save-leave.png",
        mimeType: "image/png",
        buffer: PNG_2X2,
      },
      name: `e2e-save-leave-${Date.now()}.png`,
    },
  });
  expect(up.status(), `media upload failed: ${await up.text()}`).toBe(201);
  const media = (await up.json()).id as string;
  const current = await (await request.get("/api/site-settings")).json();
  const others = (current.galleries ?? []).filter(
    (g: { name?: string }) => g?.name !== GALLERY,
  );
  const put = await request.put("/api/site-settings", {
    data: {
      galleries: [
        ...others,
        {
          name: GALLERY,
          title: TITLE,
          layout: "grid",
          items: [{ media_id: media, alt: "first alt" }],
        },
      ],
    },
  });
  expect(put.ok(), `gallery bind failed: ${await put.text()}`).toBeTruthy();
}

async function storedAlt(
  request: APIRequestContext,
): Promise<string | undefined> {
  const s = await (await request.get("/api/site-settings")).json();
  return s.galleries?.find((g: { name?: string }) => g.name === GALLERY)
    ?.items?.[0]?.alt;
}

async function openItem(page: Page) {
  await settle(page, "/workbench/content/galleries");
  await page.getByRole("button", { name: TITLE, exact: true }).click();
  await page
    .getByRole("button", { name: /^Edit image: / })
    .first()
    .click();
  return page.getByLabel("Alt — describe the image (≠ caption)");
}

test.describe("BACKLOG-0264: gallery edits survive leaving and mid-save typing", () => {
  test.beforeEach(async ({ request }) => {
    await provision(request);
  });

  test("(a) leaving within 900 ms of typing still saves the edit", async ({
    page,
    request,
  }) => {
    const alt = await openItem(page);
    const typed = `left quickly ${Date.now()}`;
    await alt.fill(typed);
    // Leave well inside the debounce: the Content section's Pages tab, through the section row.
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Pages", exact: true }).click();
    await expect(page).toHaveURL(/\/workbench\/content\/?$/);
    await expect
      .poll(() => storedAlt(request), {
        message: "the alt typed before leaving is stored",
        timeout: 8_000,
      })
      .toBe(typed);
  });

  test("(b) an edit typed while a save is in flight is saved too", async ({
    page,
    request,
  }) => {
    // Hold the FIRST save in flight until the test lets it go. The second edit is typed while
    // it's held, and the release lands well inside that edit's own 900 ms debounce, which is
    // exactly the moment the old code took the screen as saved.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let holding = true;
    await page.route("**/workbench/**", async (route) => {
      if (route.request().method() === "PUT" && holding) {
        holding = false;
        await held;
      }
      await route.continue();
    });
    const alt = await openItem(page);
    const first = `in flight ${Date.now()}`;
    const firstPut = page.waitForRequest(
      (r) => r.method() === "PUT" && r.url().includes("/workbench"),
    );
    await alt.fill(first);
    await firstPut;
    const second = `${first} and after`;
    await alt.fill(second);
    release();
    await expect
      .poll(() => storedAlt(request), {
        message: "the edit typed mid-save is stored",
        timeout: 8_000,
      })
      .toBe(second);
    await page.reload();
    await expect
      .poll(() => storedAlt(request), {
        message: "and it is still stored after a reload",
        timeout: 4_000,
      })
      .toBe(second);
  });
});
