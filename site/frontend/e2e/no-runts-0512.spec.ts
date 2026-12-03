import { expect, test, type APIRequestContext } from "@playwright/test";
import { pageBlocks, runtOf } from "./line-measure";
import { LONG_QUOTE, SHORT_QUOTE } from "./type-fixtures";

// BACKLOG-0512 — no runts from the renderer (PQ-5e). Fixture pages of headings, paragraphs, list items, quotes and a
// hero standfirst, measured at 320, 390, 768, 1024 and 1440: every block's last line holds more than one word (and
// more than two in a block of seven lines or more). The renderer ties the last words with no-break spaces; the stored
// text, copy and find-in-page, code blocks and <pre> stay as they were.

const SLUG = "e2e-0512-no-runts";
const HERO_SLUG = "e2e-0512-no-runts-hero";
const WIDTHS = [320, 390, 768, 1024, 1440];
const BLOCKS = [
  ".tlr-section h2",
  ".tlr-section h3",
  ".tlr-section p",
  ".tlr-section li",
  "blockquote.tlr-quote-text",
  ".tlr-hero__body p",
].join(", ");

const text = (t: string, over: Record<string, unknown> = {}) => ({
  type: "text",
  text: t,
  ...over,
});
const p = (...runs: ReturnType<typeof text>[]) => ({
  type: "p",
  inlines: runs,
});
const h = (type: "h2" | "h3", t: string) => ({ type, inlines: [{ text: t }] });

// Copy of the kind a first draft carries: sentences of every length, a link at the end of one, a list.
const SECTIONS = [
  {
    type: "section",
    headline: h(
      "h2",
      "Every piece begins with a conversation about what it should hold",
    ),
    content: [
      p(
        text(
          "We start at the bench with whatever you bring: a ring that no longer fits, a chain from a drawer, a stone without a setting.",
        ),
      ),
      p(
        text(
          "Then we talk about the person who will wear it, and what the piece should remember for them.",
        ),
      ),
      h("h3", "Three ways to begin the work"),
      {
        type: "ul",
        items: [
          {
            inlines: [
              text(
                "Bring the old gold, and we melt it into something new for you.",
              ),
            ],
          },
          {
            inlines: [
              text(
                "Keep the stone and reset it in a band that suits the way you live now.",
              ),
            ],
          },
          {
            inlines: [
              text(
                "Start from nothing at all and draw it together over coffee.",
              ),
            ],
          },
        ],
      },
      p(
        text(
          "Most commissions take six to eight weeks from the first sketch to the day you take it home, and you see it at each stage.",
        ),
      ),
    ],
  },
  {
    type: "section",
    headline: h("h2", "Why the last line of a block matters to a reader"),
    content: [
      p(
        text(
          "A word alone on its line reads as an accident, and the eye stops there.",
        ),
      ),
      p(
        text(
          "The house style keeps the last words of every block together, so a paragraph ends the way it was meant to, and you can read ",
        ),
        text("how the check works", { href: "/about" }),
        text("."),
      ),
      p(
        text(
          "Short lines are fine. A heading split evenly across two lines is fine as well, because neither line is left holding a single word.",
        ),
      ),
      p(
        text(
          "We measure it at five widths on every fixture page, from the smallest phone to a wide desktop screen.",
        ),
      ),
    ],
  },
];

async function putPage(
  request: APIRequestContext,
  slug: string,
  title: string,
  data: Record<string, unknown>,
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
      status: "published",
      ...data,
    },
  });
  expect(put.ok(), await put.text()).toBeTruthy();
}

test.describe("BACKLOG-0512 — no runts from the renderer", () => {
  test.beforeAll(async ({ request }) => {
    await putPage(request, SLUG, "No Runts Fixture", {
      blocks: [
        ...SECTIONS,
        { type: "blockquote", quote: SHORT_QUOTE, attribution: "A bench note" },
        {
          type: "blockquote",
          quote: LONG_QUOTE,
          attribution: "A client",
          background: "primary",
        },
        {
          type: "code",
          html: '<p class="e2e-0512-code">A code block keeps every space it was given here</p>',
          js: "",
          scss: "",
        },
        {
          type: "code_sample",
          code: "const a = 1; const b = 2; const sum = a + b;",
          language: "TypeScript",
          caption: "",
        },
      ],
    });
    await putPage(request, HERO_SLUG, "No Runts Hero Fixture", {
      hero_layout: "text_hero",
      hero_text: {
        eyebrow: "",
        headline: "Jewelry made from what you already love",
        body:
          "We melt, forge and reset the pieces you already own, so the new one carries the old one with it.\n\n" +
          "Every commission starts with a conversation at the bench.",
        cta: null,
        code: { type: "code", html: "", js: "", scss: "" },
      },
      blocks: [SECTIONS[1]],
    });
  });

  for (const width of WIDTHS) {
    test(`${width}px: no block ends on a runt, and no tied tail runs past its column`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const runts: string[] = [];
      let measured = 0;
      for (const slug of [SLUG, HERO_SLUG]) {
        await page.goto(`/${slug}`);
        await page.evaluate(() => document.fonts.ready);
        const blocks = await pageBlocks(page, BLOCKS);
        measured += blocks.length;
        // The hero's standfirst is measured too, never silently absent.
        if (slug === HERO_SLUG)
          await expect(page.locator(".tlr-hero__body p")).toHaveCount(2);
        for (const b of blocks) {
          const r = runtOf(b);
          if (r) runts.push(`${slug}: ${r}`);
        }
        const wide = await page.evaluate((sel) => {
          const out: string[] = [];
          for (const el of document.querySelectorAll(sel)) {
            if (el.scrollWidth > el.clientWidth + 1)
              out.push((el.textContent ?? "").slice(0, 40));
          }
          if (document.documentElement.scrollWidth > window.innerWidth)
            out.push("the page scrolls sideways");
          return out;
        }, BLOCKS);
        expect(wide, `${slug} @${width}: overflow`).toEqual([]);
      }
      expect(measured).toBeGreaterThan(15);
      expect(runts, `runts @${width}`).toEqual([]);
    });
  }

  test("the stored text is unchanged; copy and find-in-page read plain spaces", async ({
    page,
    request,
  }) => {
    const stored = await (
      await request.get(`/api/pages/${SLUG}?preview=1`)
    ).text();
    expect(stored).not.toContain("\\u00a0");
    expect(stored).not.toContain("\u00a0");

    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`/${SLUG}`);
    // The renderer ties the tail: the rendered paragraph carries no-break spaces, no markup.
    const last = page.locator(".tlr-section p").first();
    expect(await last.evaluate((el) => el.textContent)).toMatch(
      / without\u00a0a\u00a0setting\.$/,
    );
    expect(await last.evaluate((el) => el.children.length)).toBe(0);
    // Copy: a reader's copy (the keyboard, into the clipboard) reads plain spaces. The browser's clipboard
    // serializer turns a no-break space into a space; Selection.toString() alone would still show U+00A0.
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await last.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.keyboard.press("ControlOrMeta+c");
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(
      "We start at the bench with whatever you bring: a ring that no longer fits, a chain from a drawer, a stone without a setting.",
    );
    // Find-in-page: the tied words are found with ordinary spaces.
    const found = await page.evaluate(() => {
      window.getSelection()!.removeAllRanges();
      return (window as unknown as { find: (s: string) => boolean }).find(
        "without a setting",
      );
    });
    expect(found).toBe(true);
  });

  test("code blocks and <pre> are left alone", async ({ page }) => {
    await page.goto(`/${SLUG}`);
    const code = await page
      .locator(".e2e-0512-code")
      .evaluate((el) => el.textContent);
    expect(code).toBe("A code block keeps every space it was given here");
    const pre = await page
      .locator("pre")
      .first()
      .evaluate((el) => el.textContent);
    expect(pre).not.toContain("\u00a0");
    expect(pre).toContain("const sum = a + b;");
  });
});
