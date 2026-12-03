/**
 * BACKLOG-0310 AC-5 — the listen links read the same to the author as to the reader.
 *
 * One post, created here and deleted after: its lead Section holds a summary and three CTAs —
 * Spotify, Apple Podcasts, Audible — then a plain "/contact" CTA. The public post page and the
 * post's Content tab must both show three listen pills, in the same order, on one row (same
 * top, ±2px), each with its platform icon; the plain CTA stays a brand button. At desktop and
 * at a 390px phone.
 *
 * BACKLOG-0403 — the listen row is the FEATURE template's: only a post carrying a tag flagged
 * `feature_layout` has one. So the post carries FEATURE_TAG, created (flagged) here and deleted after.
 *
 * Read under ?preview=1 on the signed-in session, so the result does not depend on whether
 * /blog itself is published. Skips on an instance without the blog module.
 */
import { test, expect, type Locator, type Page } from "@playwright/test";

const POST = "e2e-listen-links";
const PLATFORMS = ["spotify", "apple-podcasts", "audible"];
const FEATURE_TAG = "e2e-listen-feature";

/** The flagged tag the post carries (BACKLOG-0403). Created, or re-flagged if a past run left it. */
async function ensureFeatureTag(page: Page) {
  const created = await page.request.post("/api/tags", {
    data: { slug: FEATURE_TAG, name: "E2E Listen Feature", feature_layout: true },
  });
  if (created.status() !== 201) {
    const put = await page.request.put(`/api/tags/${FEATURE_TAG}`, {
      data: { name: "E2E Listen Feature", feature_layout: true },
    });
    expect(put.status(), await put.text()).toBe(200);
  }
}

async function writePost(page: Page) {
  const request = page.request;
  await ensureFeatureTag(page);
  const found = await request.get(`/api/pages/blog/${POST}?preview=1`);
  if (!found.ok()) {
    const created = await request.post("/api/pages", {
      data: {
        slug: POST,
        title: "E2E Listen Links",
        parent_slug: "blog",
        under_module_pillar: true,
        nav_area: "private",
        html: "",
        js: "",
        scss: "",
      },
    });
    expect(created.status(), await created.text()).toBe(201);
  }
  const put = await request.put(`/api/pages/blog/${POST}`, {
    data: {
      title: "E2E Listen Links",
      html: "",
      js: "",
      scss: "",
      status: "published",
      tag_slugs: [FEATURE_TAG],
      content_mode: "blocks",
      blocks: [
        {
          type: "section",
          content: [
            { type: "p", inlines: [{ text: "The episode in one line." }] },
            {
              type: "cta",
              label: "Spotify",
              href: "https://open.spotify.com/show/e2e",
            },
            {
              type: "cta",
              // Short labels, so three pills fit one 390px line (the row wraps, by design, only
              // when the column cannot hold them — this measures the composition, not a wrap).
              label: "Apple",
              href: "https://podcasts.apple.com/us/podcast/id1",
            },
            {
              type: "cta",
              label: "Audible",
              href: "https://www.audible.com/pd/B0E2E",
            },
            { type: "cta", label: "Contact us", href: "/contact" },
          ],
        },
        {
          type: "section",
          content: [
            { type: "p", inlines: [{ text: "The rest of the post." }] },
          ],
        },
      ],
    },
  });
  expect(put.status(), await put.text()).toBe(200);
}

/** The pills' platforms in DOM order, and the spread of their tops (px). */
async function readRow(pills: Locator) {
  await expect(pills).toHaveCount(3);
  const order = await pills.evaluateAll((els) =>
    els.map((e) => e.getAttribute("data-platform")),
  );
  const tops = await pills.evaluateAll((els) =>
    els.map((e) => e.getBoundingClientRect().top),
  );
  const icons = await pills.evaluateAll((els) =>
    els.map((e) => {
      const svg = e.querySelector(":scope > svg.tlr-cta-icon");
      if (!svg) return null;
      const r = svg.getBoundingClientRect();
      return {
        w: Math.round(r.width),
        hidden: svg.getAttribute("aria-hidden"),
      };
    }),
  );
  // A WRAPPING ROW, not a stack: every line break among the row's CTA cells is FORCED — the
  // cell that starts a new line would not have fitted after the previous line's cells.
  const wrapsOnlyWhenFull = await pills.first().evaluate((pill) => {
    const row = pill.closest(".tlr-listen-row") as HTMLElement;
    const cs = getComputedStyle(row);
    const box = row.getBoundingClientRect();
    const inner =
      box.width -
      parseFloat(cs.paddingLeft) -
      parseFloat(cs.paddingRight) -
      parseFloat(cs.borderLeftWidth) -
      parseFloat(cs.borderRightWidth);
    const gap = parseFloat(cs.columnGap) || 0;
    const cells = [...row.children].filter((c) =>
      c.matches(".tlr-section-cta"),
    );
    // A cell is on the current line when it overlaps that line vertically (cells of different
    // heights — a pill and a brand button — centre on one line with different tops).
    let lineBottom = Number.NEGATIVE_INFINITY;
    let lineWidth = 0;
    for (const c of cells) {
      const r = c.getBoundingClientRect();
      if (r.top < lineBottom - 1) {
        lineWidth += gap + r.width;
        lineBottom = Math.max(lineBottom, r.bottom);
        continue;
      }
      if (lineWidth > 0 && lineWidth + gap + r.width <= inner + 0.5)
        return false;
      lineBottom = r.bottom;
      lineWidth = r.width;
    }
    return true;
  });
  return {
    order,
    spread: Math.max(...tops) - Math.min(...tops),
    firstTwoSpread: Math.abs(tops[1] - tops[0]),
    icons,
    wrapsOnlyWhenFull,
  };
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "phone", width: 390, height: 844 },
]) {
  test.describe(`BACKLOG-0310 — listen pills, page = editor (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test.beforeEach(async ({ page }) => {
      test.setTimeout(90000);
      const probe = await page.request.get("/api/modules/blog/index");
      test.skip(
        probe.status() === 404,
        "blog module not installed on this instance",
      );
      await writePost(page);
    });

    test.afterEach(async ({ page }) => {
      await page.request.delete(`/api/pages/blog/${POST}`);
      await page.request.delete(`/api/tags/${FEATURE_TAG}`);
    });

    test("the public post and its Content tab draw the same three pills in one row", async ({
      page,
    }) => {
      // The reader's page.
      await page.goto(`/blog/${POST}?preview=1`);
      const publicRow = page.locator(
        ".tlr-post-body .tlr-section.tlr-listen-row",
      );
      await expect(publicRow).toHaveCount(1);
      const pub = await readRow(
        publicRow.locator(".tlr-cta-button.tlr-cta-listen"),
      );
      expect(pub.order).toEqual(PLATFORMS);
      expect(pub.spread).toBeLessThanOrEqual(2);
      expect(pub.wrapsOnlyWhenFull).toBe(true);
      for (const icon of pub.icons)
        expect(icon).toEqual({ w: 22, hidden: "true" });
      // The plain CTA in the same row is still the brand button.
      await expect(
        publicRow.locator(
          '.tlr-cta-button:not(.tlr-cta-listen)[href="/contact"]',
        ),
      ).toHaveCount(1);
      // Only the LEAD section is the row.
      await expect(page.locator(".tlr-cta-listen")).toHaveCount(3);

      // The author's editor.
      await page.goto(`/workbench/${POST}/content`);
      await expect(page.locator("[data-listen-item]")).toHaveCount(1);
      const editorRow = page.locator(".tlr-sec-editor.tlr-listen-row");
      await expect(editorRow).toHaveCount(1);
      const ed = await readRow(
        editorRow.locator(
          ".tlr-cta-collapsed > .tlr-cta-button.tlr-cta-listen",
        ),
      );
      expect(ed.order).toEqual(pub.order);
      expect(ed.wrapsOnlyWhenFull).toBe(true);
      expect(ed.firstTwoSpread).toBeLessThanOrEqual(2);
      // At desktop the editor's column holds all three on one line, as the page does. At 390px
      // the editor's column is ~270px (the block rail and the card's padding come out of the
      // phone's width), narrower than three pills: the SAME row rule then wraps the third, as the
      // page would at that width — measured by `wrapsOnlyWhenFull` above, not excused.
      if (viewport.name === "desktop") expect(ed.spread).toBeLessThanOrEqual(2);
      for (const icon of ed.icons)
        expect(icon).toEqual({ w: 22, hidden: "true" });
      await expect(
        editorRow.locator(
          ".tlr-cta-collapsed > .tlr-cta-button:not(.tlr-cta-listen)",
        ),
      ).toHaveCount(1);

      // The SAME look: one rule draws both (white ground, pill radius, the same type).
      const look = (l: Locator) =>
        l.first().evaluate((e) => {
          const s = getComputedStyle(e);
          return {
            bg: s.backgroundColor,
            color: s.color,
            border: s.borderTopColor,
            radius: s.borderTopLeftRadius,
            size: s.fontSize,
            height: Math.round(e.getBoundingClientRect().height),
          };
        });
      const pubLook = await (async () => {
        await page.goto(`/blog/${POST}?preview=1`);
        return look(page.locator(".tlr-cta-listen"));
      })();
      await page.goto(`/workbench/${POST}/content`);
      const edLook = await look(
        page.locator(".tlr-sec-editor .tlr-cta-listen"),
      );
      expect(edLook).toEqual(pubLook);
      expect(pubLook.bg).toBe("rgb(255, 255, 255)");

      // Opening a pill still opens the CTA editor (fields + preview), and the preview is the pill.
      await page
        .locator('.tlr-sec-editor .tlr-cta-listen[data-platform="spotify"]')
        .click();
      const open = page.locator(".tlr-cta-editor");
      await expect(open).toHaveCount(1);
      await expect(open.getByLabel("Button text")).toHaveValue("Spotify");
      await expect(
        open.locator(
          '.tlr-cta-preview .tlr-cta-listen[data-platform="spotify"] svg',
        ),
      ).toHaveCount(1);
    });
  });
}
