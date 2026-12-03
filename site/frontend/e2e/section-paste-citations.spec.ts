/**
 * BACKLOG-0452 — copy, cut and paste a paragraph with its citations.
 *
 *   AC-3  a cited paragraph copied from one page and pasted onto another brings its sources: the
 *         target gets a Citations block, the markers point at it, and the public page (raw server
 *         HTML, JS off) links each marker to a source in its own list.
 *   AC-2/4 cut and paste on the same page keeps every marker on the same source, adds no duplicate,
 *         and removes no source.
 *
 * The clipboard is driven with synthetic ClipboardEvents over one DataTransfer, carried across
 * the navigation in Node: the editor's own copy/cut/paste handlers do the work, and the run does
 * not depend on a headless browser's system clipboard. Hermetic (PQ-7): two pages of its own,
 * rewritten before each test.
 */
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

const STAMP = Date.now().toString(36).slice(-6);
const SOURCE = `e2e-0452-source-${STAMP}`;
const TARGET = `e2e-0452-target-${STAMP}`;

const sources = [
  {
    type: "citation",
    cid: "smith",
    title: `Smith ${STAMP}`,
    url: "https://example.com/smith",
    note: null,
  },
  {
    type: "citation",
    cid: "jones",
    title: `Jones ${STAMP}`,
    url: null,
    note: "p. 4",
  },
];
const section = (headline: string, paragraphs: unknown[][]) => ({
  type: "section",
  headline: { type: "h2", inlines: [{ text: headline }] },
  content: paragraphs.map((inlines) => ({ type: "p", inlines })),
});
const text = (t: string) => ({ type: "text", text: t });
const cite = (cid: string) => ({ type: "cite", cite_id: cid });

async function putPage(
  request: APIRequestContext,
  slug: string,
  blocks: unknown[],
) {
  const existing = await request.get(`/api/pages/${slug}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: {
        slug,
        title: slug,
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
      },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${slug}`, {
    data: {
      title: slug,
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

async function blocksOf(request: APIRequestContext, slug: string) {
  const res = await request.get(`/api/pages/${slug}?preview=1`);
  return ((await res.json()) as { blocks: Record<string, unknown>[] }).blocks;
}

/** Select a whole line and dispatch `kind` on it; returns what the editor wrote. */
async function copyLine(
  page: Page,
  line: string,
  kind: "copy" | "cut",
): Promise<Record<string, string>> {
  return page.evaluate(
    ({ line, kind }) => {
      const el = document.querySelector<HTMLElement>(line)!;
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      const dt = new DataTransfer();
      el.dispatchEvent(
        new ClipboardEvent(kind, {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
      return Object.fromEntries(dt.types.map((t) => [t, dt.getData(t)]));
    },
    { line, kind },
  );
}

/** Put the caret at the end of a line and paste `data` there. */
async function pasteAtEnd(
  page: Page,
  line: string,
  data: Record<string, string>,
) {
  await page.evaluate(
    ({ line, data }) => {
      const el = document.querySelector<HTMLElement>(line)!;
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      const dt = new DataTransfer();
      for (const [k, v] of Object.entries(data)) dt.setData(k, v);
      el.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    { line, data },
  );
}

const firstParagraph = ".tlr-blockstack .tlr-sec-line-text[data-addr='c0']";
const saved = (page: Page, slug: string) =>
  page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" && r.url().includes(`/workbench/${slug}`),
  );

test("AC-1/AC-3: a cited paragraph pasted onto another page brings its sources, and the markers link to them", async ({
  page,
  request,
}) => {
  await putPage(request, SOURCE, [
    section("Claims", [
      [
        text("Hemp is full spectrum"),
        cite("smith"),
        text(" and more"),
        cite("jones"),
      ],
    ]),
    { type: "citations", title: "Sources", citations: sources },
  ]);
  await putPage(request, TARGET, [
    section("Target", [[text("Target paragraph. ")]]),
  ]);

  await page.goto(`/workbench/${SOURCE}/content`);
  await expect(page.locator(firstParagraph)).toContainText(
    "Hemp is full spectrum",
  );
  const data = await copyLine(page, firstParagraph, "copy");
  // AC-1: both flavours.
  expect(data["text/plain"]).toBe("Hemp is full spectrum[1] and more[2]");
  expect(
    JSON.parse(data["application/x-tailor-section+json"]).citations,
  ).toHaveLength(2);

  await page.goto(`/workbench/${TARGET}/content`);
  await expect(page.locator(firstParagraph)).toContainText("Target paragraph.");
  const done = saved(page, TARGET);
  await pasteAtEnd(page, firstParagraph, data);
  expect((await done).status()).toBe(200);

  await expect
    .poll(
      async () =>
        (await blocksOf(request, TARGET)).some((b) => b.type === "citations"),
      {
        message: "the target page gained a Citations block",
      },
    )
    .toBe(true);
  const blocks = await blocksOf(request, TARGET);
  const list = blocks.find((b) => b.type === "citations") as {
    citations: { cid: string; title: string }[];
  };
  expect(list.citations.map((c) => c.title)).toEqual([
    `Smith ${STAMP}`,
    `Jones ${STAMP}`,
  ]);
  expect(blocks.at(-1)?.type).toBe("citations"); // the last slot (block-stack rule)
  const para = (
    blocks[0] as {
      content: { inlines: { type: string; cite_id?: string }[] }[];
    }
  ).content[0];
  const cids = para.inlines
    .filter((i) => i.type === "cite")
    .map((i) => i.cite_id);
  expect(cids).toEqual(list.citations.map((c) => c.cid));

  // Public, JS off: each marker links to a source in this page's own list.
  const html = await (await request.get(`/${TARGET}`)).text();
  for (const cid of cids) {
    expect(html).toContain(`href="#cite-${cid}"`);
    expect(html).toContain(`id="cite-${cid}"`);
  }
});

test("AC-2/AC-4: cut and paste on the same page keeps each marker's source, adds none, removes none", async ({
  page,
  request,
}) => {
  await putPage(request, SOURCE, [
    section("Claims", [
      [text("First claim"), cite("smith")],
      [text("Second claim"), cite("jones")],
    ]),
    { type: "citations", title: "Sources", citations: sources },
  ]);
  await page.goto(`/workbench/${SOURCE}/content`);
  await expect(page.locator(firstParagraph)).toContainText("First claim");

  const cutDone = saved(page, SOURCE);
  const data = await copyLine(page, firstParagraph, "cut");
  expect((await cutDone).status()).toBe(200);
  const second = ".tlr-blockstack .tlr-sec-line-text[data-addr='c1']";
  const pasteDone = saved(page, SOURCE);
  await pasteAtEnd(
    page,
    (await page.locator(second).count()) ? second : firstParagraph,
    data,
  );
  expect((await pasteDone).status()).toBe(200);

  await expect
    .poll(async () => JSON.stringify(await blocksOf(request, SOURCE)))
    .toContain("First claim");
  const blocks = await blocksOf(request, SOURCE);
  const list = blocks.find((b) => b.type === "citations") as {
    citations: { cid: string }[];
  };
  expect(list.citations.map((c) => c.cid)).toEqual(["smith", "jones"]); // none added, none removed
  const all = JSON.stringify(blocks[0]);
  expect(all.match(/"cite_id":"smith"/g)).toHaveLength(1);
  expect(all.match(/"cite_id":"jones"/g)).toHaveLength(1);
});
