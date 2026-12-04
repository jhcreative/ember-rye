import { expect, test, type APIRequestContext } from "@playwright/test";

// BACKLOG-0568: a gallery that starts in the first screen does not shift the page as it un-defers.
//
// `.tlr-gallery { content-visibility: auto; contain-intrinsic-size: auto 213px }` (0112) lays an in-view gallery out at
// the 213px placeholder for the first frame and at its real height a frame later, pushing everything under it down
// (Ember & Rye's The Band Sessions at 390: CLS 0.21, the footer out of view). The page's first media block, when it is
// a gallery, is now never deferred; a later gallery still is.
//
// The page is the measured shape: a short lead Section, then a nine-photo grid gallery (about 1000px at 390), then a
// second gallery far below. Observed from before the document parses (an init script), buffered, at 390 and 1440.
// The assertion is NO SHIFT FROM THE GALLERY DOWN: no source inside a gallery, a Section or the footer. The header's own
// font-swap shift (the primary nav, about 0.00004 at 1440) is BACKLOG-0523's, not this ticket's; the page-wide figure
// rides along in the message.
// Hermetic (PQ-7): its own page and its own two site gallery bindings, re-put on every run.

const SLUG = "e2e-gallery-first-screen-0568";
const FIRST = "e2e-0568-first";
const LATER = "e2e-0568-later";

async function provision(request: APIRequestContext): Promise<void> {
  const list = await request.get("/api/media?limit=1");
  expect(
    list.ok(),
    `could not read the media library (${list.status()})`,
  ).toBeTruthy();
  const body = await list.json();
  const items: Array<{ id: string }> = Array.isArray(body)
    ? body
    : (body.items ?? []);
  expect(
    items.length,
    "the media library is empty; fixtures.setup.ts seeds one image",
  ).toBeGreaterThan(0);
  const mediaId = items[0].id;
  const gallery = (name: string, count: number) => ({
    name,
    title: null,
    layout: "grid",
    lightbox: true,
    items: Array.from({ length: count }, (_, i) => ({
      media_id: mediaId,
      alt: `Session photo ${i + 1}`,
    })),
  });

  const settings = await request.get("/api/site-settings");
  expect(
    settings.ok(),
    `site settings unreadable (${settings.status()})`,
  ).toBeTruthy();
  const current = await settings.json();
  const others = (current.galleries ?? []).filter(
    (g: { name?: string }) => g?.name !== FIRST && g?.name !== LATER,
  );
  const bound = await request.put("/api/site-settings", {
    data: { galleries: [...others, gallery(FIRST, 9), gallery(LATER, 3)] },
  });
  expect(
    bound.ok(),
    `could not bind the galleries (${bound.status()}): ${await bound.text()}`,
  ).toBeTruthy();

  const found = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (!found.ok()) {
    const created = await request.post("/api/pages", {
      data: {
        slug: SLUG,
        title: "The Band Sessions",
        html: "",
        js: "",
        scss: "",
        nav_area: "private",
      },
    });
    expect(
      created.ok(),
      `create failed (${created.status()}): ${await created.text()}`,
    ).toBeTruthy();
  }
  const filler = Array.from({ length: 12 }, (_, i) => ({
    type: "p",
    inlines: [
      {
        text: `Paragraph ${i + 1} keeps the second gallery well below the first screen.`,
      },
    ],
  }));
  const put = await request.put(`/api/pages/${SLUG}`, {
    data: {
      title: "The Band Sessions",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      blocks: [
        {
          type: "section",
          headline: { type: "h2", inlines: [] },
          content: [
            { type: "p", inlines: [{ text: "Two days in the barn." }] },
          ],
        },
        { type: "image", fit: "cover", gallery_name: FIRST },
        {
          type: "section",
          headline: { type: "h2", inlines: [{ text: "After" }] },
          content: filler,
        },
        { type: "image", fit: "cover", gallery_name: LATER },
      ],
    },
  });
  expect(
    put.ok(),
    `page save failed (${put.status()}): ${await put.text()}`,
  ).toBeTruthy();
}

test.describe("BACKLOG-0568: a first-screen gallery holds still", () => {
  test.beforeAll(async ({ request }) => {
    await provision(request);
  });

  for (const width of [390, 1440]) {
    test(`a cold load shifts nothing at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript(() => {
        const w = window as unknown as {
          __cls: number;
          __shifts: string[];
          __below: string[];
        };
        w.__cls = 0;
        w.__shifts = [];
        w.__below = [];
        const BELOW = ".tlr-gallery, .tlr-section, .tlr-site-footer";
        new PerformanceObserver((list) => {
          for (const e of list.getEntries() as unknown as {
            value: number;
            hadRecentInput: boolean;
            sources?: { node: Node | null }[];
          }[]) {
            if (e.hadRecentInput) continue;
            w.__cls += e.value;
            const nodes = (e.sources ?? []).map((s) =>
              s.node instanceof Element
                ? `${s.node.nodeName}.${s.node.className}`
                : (s.node?.nodeName ?? "(gone)"),
            );
            w.__shifts.push(`${e.value.toFixed(4)} ${nodes.join(", ")}`);
            for (const src of e.sources ?? []) {
              const el =
                src.node instanceof Element
                  ? src.node
                  : (src.node?.parentElement ?? null);
              if (el?.closest(BELOW))
                w.__below.push(`${el.nodeName}.${el.className}`);
            }
          }
        }).observe({ type: "layout-shift", buffered: true });
      });
      await page.goto(`/${SLUG}`);
      const first = page.locator(`.tlr-gallery[data-gallery="${FIRST}"]`);
      await expect(first).toBeVisible();
      // The precondition (PQ-5a): the gallery really starts inside the first screen, or a 0 proves nothing.
      const top = await first.evaluate((el) => el.getBoundingClientRect().top);
      expect(
        top,
        "the first gallery must start in the first screen",
      ).toBeLessThan(844);
      await page.evaluate(
        () =>
          new Promise((r) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => setTimeout(r, 500)),
            ),
          ),
      );
      const { cls, shifts, below } = await page.evaluate(() => {
        const w = window as unknown as {
          __cls: number;
          __shifts: string[];
          __below: string[];
        };
        return { cls: w.__cls, shifts: w.__shifts, below: w.__below };
      });
      expect(
        below,
        `shifted from the gallery down at ${width} (page-wide CLS ${cls}: ${shifts.join(" | ")})`,
      ).toEqual([]);
    });
  }

  test("the first gallery is laid out from the first frame; a later one keeps 0112's deferral", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/${SLUG}`);
    const cv = (name: string) =>
      page
        .locator(`.tlr-gallery[data-gallery="${name}"]`)
        .evaluate((el) => getComputedStyle(el).contentVisibility);
    expect(await cv(FIRST)).toBe("visible");
    expect(await cv(LATER)).toBe("auto");
  });
});
