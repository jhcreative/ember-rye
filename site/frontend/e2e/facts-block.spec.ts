import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./axe";
import { trackConsoleErrors } from "./console";

// BACKLOG-0506: PP-14 instance e2e for the Facts block.
//
//   1. THE PUBLISHED PAGE, written through the API: a `<dl>` of rows (a `<dt>` each, a `<dd>` per
//      value), a linked value as a real link, the label smaller and lighter than the value; axe
//      clean on the `<dl>` (public rules, contrast included); no sideways scroll at 320.
//   2. THE WORKBENCH: the rows edit in place (add, reorder, remove), a refused link says why under
//      its field and holds the save, and the saved block reads back in the new order.
//
// Red on the pre-fix tree: the server refuses a `facts` block (422), so neither page provisions.

const RENDER_SLUG = "e2e-0506-facts";
const EDITOR_SLUG = "e2e-0506-facts-editor";

async function putPage(
  request: APIRequestContext,
  slug: string,
  title: string,
  blocks: unknown[],
) {
  const existing = await request.get(`/api/pages/${slug}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug, title, html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${slug}`, {
    data: {
      title,
      html: "",
      js: "",
      scss: "",
      content_mode: "blocks",
      blocks,
      status: "published",
    },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

const PLATE = {
  type: "facts",
  rows: [
    {
      label: "Metals",
      values: [
        { text: "18k yellow gold", href: "/metals/gold" },
        { text: "Sterling silver" },
      ],
    },
    { label: "Stones", values: [{ text: "Montana sapphire" }] },
    {
      label: "Tags",
      values: [
        { text: "Rings", href: "/tags/rings" },
        { text: "Commissions", href: "/tags/commissions" },
      ],
    },
  ],
};

test.describe("BACKLOG-0506: the published page", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, RENDER_SLUG, "Facts Fixture", [
      {
        type: "section",
        headline: { type: "h2", inlines: [{ text: "The piece" }] },
        content: [
          {
            type: "p",
            inlines: [
              { type: "text", text: "A ring made from a family's gold." },
            ],
          },
        ],
      },
      PLATE,
    ]);
  });

  test("a <dl>: a <dt> per row, a <dd> per value, links real, label quieter than value", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await page.goto(`/${RENDER_SLUG}`);
    const dl = page.locator("dl.tlr-facts");
    await expect(dl).toHaveCount(1);
    await expect(dl.locator("dt")).toHaveText(["Metals", "Stones", "Tags"]);
    await expect(dl.locator("dd")).toHaveCount(5);
    await expect(
      dl.getByRole("link", { name: "18k yellow gold" }),
    ).toHaveAttribute("href", "/metals/gold");
    await expect(
      dl.locator("dd", { hasText: "Sterling silver" }).locator("a"),
    ).toHaveCount(0);
    const sizes = await page.evaluate(() => {
      const dt = getComputedStyle(document.querySelector(".tlr-facts dt")!);
      const dd = getComputedStyle(document.querySelector(".tlr-facts dd")!);
      return {
        dt: parseFloat(dt.fontSize),
        dd: parseFloat(dd.fontSize),
        dtW: Number(dt.fontWeight),
        ddW: Number(dd.fontWeight),
      };
    });
    expect(sizes.dt).toBeLessThan(sizes.dd);
    expect(sizes.dtW).toBeLessThanOrEqual(sizes.ddW);
    expect(errors).toEqual([]);
  });

  test("axe: no serious WCAG 2.1 AA violation on the <dl> (public rules, contrast included)", async ({
    page,
  }) => {
    await page.goto(`/${RENDER_SLUG}`);
    await expectNoSeriousA11yViolations(page, "dl.tlr-facts", {
      publicPage: true,
    });
  });

  test("phone (320px): no sideways scroll, every row inside the screen", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(`/${RENDER_SLUG}`);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(sw).toBeLessThanOrEqual(320);
    const box = await page.locator("dl.tlr-facts").boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  });
});

test.describe("BACKLOG-0506: the Workbench editor", () => {
  test.beforeEach(async ({ request }) => {
    await putPage(request, EDITOR_SLUG, "Facts Editor Fixture", [
      {
        type: "facts",
        rows: [{ label: "Metals", values: [{ text: "Gold" }] }],
      },
    ]);
  });

  test("add a row, refuse an unsafe link, reorder, remove a value, save and read back", async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await page.goto(`/workbench/${EDITOR_SLUG}/content`);
    await page.evaluate(() => window.sessionStorage.clear());
    await page.goto(`/workbench/${EDITOR_SLUG}/content`);

    const editor = page.locator(".tlr-facts-editor");
    await expect(editor).toBeVisible();
    await expect(editor.getByLabel("Label", { exact: true })).toHaveValue(
      "Metals",
    );

    await editor.getByRole("button", { name: "Add row" }).click();
    const second = editor.locator(".tlr-facts-editor-row").nth(1);
    await second.getByLabel("Label", { exact: true }).fill("Stones");
    await second.getByLabel("Value", { exact: true }).fill("Sapphire");
    await expect(page.getByText(/not saved/i)).toHaveCount(0);

    // A refused link says why under its own field, and holds the save (the block is already saved, so the notice says its changes wait).
    await second
      .getByLabel("Link", { exact: true })
      .fill("javascript:alert(1)");
    await expect(
      second.getByText(
        "href must be https:// or a site-relative path ('/…' or '#…')",
      ),
    ).toBeVisible();
    await expect(
      page.getByText("Changes not saved: fix the link marked below."),
    ).toBeVisible();
    await second.getByLabel("Link", { exact: true }).fill("/stones/sapphire");
    await expect(page.getByText(/not saved/i)).toHaveCount(0);

    // A second value on the first row, then removed again; then Stones moves above Metals.
    const first = editor.locator(".tlr-facts-editor-row").first();
    await first.getByRole("button", { name: "Add value" }).click();
    await expect(first.getByLabel("Value", { exact: true })).toHaveCount(2);
    await first.getByRole("button", { name: "Remove value" }).last().click();
    await expect(first.getByLabel("Value", { exact: true })).toHaveCount(1);
    await second.getByRole("button", { name: "Move row up" }).click();
    await expect(
      editor.getByLabel("Label", { exact: true }).first(),
    ).toHaveValue("Stones");

    const putDone = page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        r.url().includes(`/workbench/${EDITOR_SLUG}`),
    );
    await page.getByRole("link", { name: "Page", exact: true }).click();
    expect((await putDone).ok()).toBeTruthy();
    expect(errors).toEqual([]);

    const read = await page.request.get(`/api/pages/${EDITOR_SLUG}?preview=1`);
    expect((await read.json()).blocks).toEqual([
      {
        type: "facts",
        rows: [
          {
            label: "Stones",
            values: [{ text: "Sapphire", href: "/stones/sapphire" }],
          },
          { label: "Metals", values: [{ text: "Gold" }] },
        ],
      },
    ]);
  });
});

// v1.1.6 cold review m-2: focus follows the row. With rows keyed by index, "Move row down" swapped
// the data under the same DOM nodes, so focus stayed at the old index (now the other row's button)
// and a second press moved the row back; "Remove row" dropped focus to <body>.
const FOCUS_SLUG = "e2e-0506-facts-focus";

test.describe("v1.1.6 m-2: the Facts editor keeps focus on the row", () => {
  test.beforeEach(async ({ request }) => {
    await putPage(request, FOCUS_SLUG, "Facts Focus Fixture", [
      {
        type: "facts",
        rows: ["One", "Two", "Three"].map((label) => ({
          label,
          values: [{ text: `${label} value` }],
        })),
      },
    ]);
  });

  const labels = (page: Page) =>
    page
      .locator(".tlr-facts-editor")
      .getByLabel("Label", { exact: true })
      .evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  const focused = (page: Page) =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const row = el?.closest(".tlr-facts-editor-row");
      const label = row?.querySelector("input") as HTMLInputElement | null;
      return {
        control:
          el?.getAttribute("aria-label") ??
          (el as HTMLInputElement | null)?.value ??
          el?.tagName,
        row: label?.value ?? null,
        tag: el?.tagName ?? null,
        text: el?.textContent?.trim() ?? "",
      };
    });

  test("Move row down twice moves the same row twice, and focus stays on it", async ({
    page,
  }) => {
    await page.goto(`/workbench/${FOCUS_SLUG}/content`);
    const editor = page.locator(".tlr-facts-editor");
    await expect(editor.locator(".tlr-facts-editor-row")).toHaveCount(3);
    await editor
      .locator(".tlr-facts-editor-row")
      .first()
      .getByRole("button", { name: "Move row down" })
      .focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => labels(page)).toEqual(["Two", "One", "Three"]);
    expect(await focused(page)).toMatchObject({
      control: "Move row down",
      row: "One",
    });
    await page.keyboard.press("Enter");
    await expect.poll(() => labels(page)).toEqual(["Two", "Three", "One"]);
    // At the bottom "Move row down" is disabled, so focus takes the row's other arrow.
    expect(await focused(page)).toMatchObject({
      control: "Move row up",
      row: "One",
    });
  });

  test("Remove row puts focus on the next row's label, or Add row when none is left", async ({
    page,
  }) => {
    await page.goto(`/workbench/${FOCUS_SLUG}/content`);
    const editor = page.locator(".tlr-facts-editor");
    await expect(editor.locator(".tlr-facts-editor-row")).toHaveCount(3);
    await editor
      .locator(".tlr-facts-editor-row")
      .first()
      .getByRole("button", { name: "Remove row" })
      .focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => labels(page)).toEqual(["Two", "Three"]);
    expect(await focused(page)).toMatchObject({ tag: "INPUT", row: "Two" });

    // The last row removed: focus steps back to the row above.
    await editor
      .locator(".tlr-facts-editor-row")
      .last()
      .getByRole("button", { name: "Remove row" })
      .focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => labels(page)).toEqual(["Two"]);
    expect(await focused(page)).toMatchObject({ tag: "INPUT", row: "Two" });

    // The only row removed: focus lands on Add row.
    await editor.getByRole("button", { name: "Remove row" }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => labels(page)).toEqual([]);
    expect(await focused(page)).toMatchObject({
      tag: "BUTTON",
      text: "Add row",
    });
  });
});
