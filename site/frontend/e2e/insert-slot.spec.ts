/**
 * BACKLOG-0446 AC-1/AC-2 — a new block lands in the slot the author clicked.
 *
 * Found on the RSB home page (2026-10-21): "Sources" sits at 5 of 11, under the reviews it cites,
 * and every `+` below it landed at 5, three to six blocks above the click, silently. John: "it
 * inserts 3-4 spots above where I clicked insert - so had to scroll up to see that it was working".
 *
 *   AC-1 — a mid-page citations block moves nothing; only a LAST one keeps an insert above it
 *   AC-2 — that one move says where the block went, on the block, and scrolls it into view
 *
 * Hermetic (PQ-7): its own two pages, rewritten each run.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const MID = "e2e-0446-mid-sources";
const LAST = "e2e-0446-last-sources";

const quote = (q: string) => ({ type: "blockquote", quote: q });
const sources = {
  type: "citations",
  title: "Sources",
  citations: [{ type: "citation", cid: "ref-1", title: "Source one", url: "https://example.org/one" }],
};

async function putPage(request: APIRequestContext, slug: string, blocks: unknown[]) {
  const existing = await request.get(`/api/pages/${slug}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug, title: slug, html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${slug}`, {
    data: { title: slug, html: "", js: "", scss: "", content_mode: "blocks", blocks, status: "published" },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

/** Each stack item, read from its editor: a quote's text (its live preview), "sources", or "new"
 *  for a just-added quote still showing its placeholder. */
async function stack(page: Page): Promise<string[]> {
  return page.locator(".tlr-blockstack > .tlr-blockstack-item").evaluateAll((items) =>
    items.map((item) => {
      if (item.querySelector(".tlr-citations-editor")) return "sources";
      if (item.querySelector(".tlr-quote-placeholder")) return "new";
      return item.querySelector(".tlr-quote-inner")?.textContent?.trim() ?? "?";
    }),
  );
}

async function insertQuoteAt(page: Page, slot: string) {
  await page.getByRole("button", { name: `+Panel ${slot}`, exact: true }).click();
  const picker = page.getByRole("dialog");
  await picker.locator(".tlr-add-pane--root .tlr-add-choice", { hasText: "Blockquote" }).click();
}

test.beforeAll(async ({ request }) => {
  await putPage(request, MID, [quote("Quote A"), quote("Quote B"), sources, quote("Quote C"), quote("Quote D")]);
  await putPage(request, LAST, [quote("Quote A"), quote("Quote B"), sources]);
});

test("AC-1: below a mid-page Sources, the block lands where it was asked", async ({ page }) => {
  await page.goto(`/workbench/${MID}/content`);
  await expect.poll(() => stack(page)).toEqual(["Quote A", "Quote B", "sources", "Quote C", "Quote D"]);
  await insertQuoteAt(page, "before blockquote block 5"); // the slot between C and D
  await expect.poll(() => stack(page)).toEqual(["Quote A", "Quote B", "sources", "Quote C", "new", "Quote D"]);
  await expect(page.locator(".tlr-blockstack-item [role=status]")).toHaveCount(0); // nothing moved, nothing to say
});

test("AC-2: below a LAST Sources, the block goes above it, says so and is in view", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 }); // short, so a silent move would be out of view
  await page.goto(`/workbench/${LAST}/content`);
  await expect.poll(() => stack(page)).toEqual(["Quote A", "Quote B", "sources"]);
  await insertQuoteAt(page, "at end");
  await expect.poll(() => stack(page)).toEqual(["Quote A", "Quote B", "new", "sources"]);
  const note = page.locator(".tlr-blockstack-item").nth(2).getByRole("status");
  await expect(note).toHaveText("Added above Sources: the sources stay last.");
  await expect(note).toBeInViewport();
});
