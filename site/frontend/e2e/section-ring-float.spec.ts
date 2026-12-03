import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { decodePng, solidPng } from "./png";

/**
 * BACKLOG-0348: the active element's selection ring keeps to the text, not across the image.
 *
 * John, 2026-10-04: "in Section panels that have image left/right - the selection outline for h3/p
 * runs full length across the images, even tho actual text input box behaves as expected
 * respecting its own column."
 *
 * The image is a CSS float. A block beside a float keeps its full-width box, and only its line
 * boxes get shorter, so the caret keeps to the column. But the ring is
 * `.tlr-sec-line-text[data-active]::after { inset: -5px }`, which is drawn on that full-width
 * box, so it runs across the picture. On image-left, the controls tab that measures the same box
 * lands on the picture too.
 *
 * Two independent measures, because one of them alone could be fooled:
 *   - GEOMETRY: the `::after` box, from its computed insets plus the element's box. Beside the
 *     image it must sit wholly in the text column. Where a paragraph continues under the image,
 *     the box legitimately spans the column, so the spec requires the clip that notches it.
 *   - PAINT: a screenshot of the image's own box must hold nothing but the image's solid colour.
 *     The ring, its tab and its edge are all pixels, and no DOM query can see a pseudo-element.
 *     This is what fails on the unfixed tree, and a clip that cuts the wrong corner fails it too.
 *
 * Self-provisioned: its own solid-colour upload and its own page, so it shares nothing.
 */
const SLUG = "e2e-0348-ring-float";
const IMAGE_RGB: [number, number, number] = [230, 190, 90]; // amber: far from the #333 ring and the white tab
const SHOTS = process.env.E2E_0348_SHOTS; // a directory: write the screenshots Jony reviews

const words = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    ["Every", "element", "earns", "its", "place", "and", "the", "ring", "says", "what", "you", "edit"][i % 12],
  ).join(" ");
const text = (t: string) => [{ text: t }];

async function provision(request: APIRequestContext): Promise<void> {
  const name = "e2e-0348-float.png";
  const up = await request.post("/api/media", {
    multipart: { file: { name, mimeType: "image/png", buffer: solidPng(800, 600, IMAGE_RGB) }, name },
  });
  let mediaId: string | undefined = up.status() === 201 ? (await up.json()).id : undefined;
  if (!mediaId) {
    const list = await (await request.get("/api/media?limit=200")).json();
    mediaId = (Array.isArray(list) ? list : list.items ?? []).find(
      (m: { filename?: string; name?: string; id: string }) => (m.name ?? m.filename) === name,
    )?.id;
  }
  expect(mediaId, `upload ${name}: ${up.status()}`).toBeTruthy();

  const content = [
    { type: "h3", inlines: text("A subheading beside the image") },
    { type: "p", inlines: text("A short paragraph that stays beside the image.") },
    // Long enough to run past a 400 × 300 image in the narrowed column, then on under it.
    { type: "p", inlines: text(`${words(170)}.`) },
  ];
  const section = (placement: string | null) => ({
    type: "section",
    keep_narrow: false,
    headline: { type: "h2", inlines: text(placement ? `Image ${placement}` : "No image") },
    image: placement
      ? { type: "figure", media_id: mediaId, alt: "A solid test figure", placement, float_width: 400 }
      : null,
    content,
  });

  const found = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (!found.ok()) {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: "E2E 0348 ring", html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.status(), await created.text()).toBe(201);
  }
  const put = await request.put(`/api/pages/${SLUG}`, {
    data: {
      title: "E2E 0348 ring",
      html: "",
      js: "",
      scss: "",
      content_mode: "blocks",
      blocks: [section("float-right"), section("float-left"), section(null)],
    },
  });
  expect(put.status(), await put.text()).toBe(200);
}

type Box = { left: number; top: number; right: number; bottom: number };

/** Click into the Nth Section's content element at its first line, and wait for the ring. */
async function activate(page: Page, shell: number, addr: string): Promise<void> {
  const el = page.locator(".tlr-sec-editor-shell").nth(shell).locator(`[data-addr="${addr}"]`);
  await el.scrollIntoViewIfNeeded();
  const pt = await el.evaluate((node) => {
    const firstLine = () => {
      const r = document.createRange();
      r.selectNodeContents(node);
      return [...r.getClientRects()].find((q) => q.width > 0)!;
    };
    // A paragraph taller than the viewport can be "in view" with its first line scrolled away, or
    // under the sticky header: bring that line to 40% of the viewport in whatever pane scrolls.
    let pane: Element | null = node.parentElement;
    while (pane && !(pane.scrollHeight > pane.clientHeight && /auto|scroll/.test(getComputedStyle(pane).overflowY)))
      pane = pane.parentElement;
    (pane ?? document.scrollingElement!).scrollBy(0, firstLine().top - innerHeight * 0.4);
    const first = firstLine();
    return { x: first.left + Math.min(20, first.width / 2), y: first.top + first.height / 2 };
  });
  await page.mouse.click(pt.x, pt.y);
  await expect(el).toHaveAttribute("data-active");
  // The padding-breathe (120 ms) and the tab's settle-and-reveal (130 ms) re-measure the ring.
  await expect(page.locator(".tlr-sec-editor-shell").nth(shell).locator(".tlr-sec-spine-active")).toHaveAttribute("data-ready");
  await page.waitForTimeout(250);
}

/** The ring's geometry and style, the image's box and the text's line boxes, for one element. */
async function measure(page: Page, shell: number, addr: string) {
  return page
    .locator(".tlr-sec-editor-shell")
    .nth(shell)
    .evaluate((root, a) => {
      const el = root.querySelector(`[data-addr="${a}"]`) as HTMLElement;
      const box = (r: DOMRect) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      const e = el.getBoundingClientRect();
      const cs = getComputedStyle(el, "::after");
      const px = (v: string) => parseFloat(v);
      const range = document.createRange();
      range.selectNodeContents(el);
      const img = root.querySelector(".tlr-sec-figure img") as HTMLElement | null;
      const tab = root.querySelector(".tlr-sec-spine-active") as HTMLElement;
      return {
        band: (root.querySelector(".tlr-sec-editor") as HTMLElement).dataset.band,
        float: img ? getComputedStyle(img.parentElement!).float : null,
        ring: {
          left: e.left + px(cs.left),
          top: e.top + px(cs.top),
          right: e.right - px(cs.right),
          bottom: e.bottom - px(cs.bottom),
        },
        element: box(e),
        clip: cs.clipPath,
        border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
        image: img ? box(img.getBoundingClientRect()) : null,
        lines: [...range.getClientRects()].filter((r) => r.width > 0).map(box),
        tab: box(tab.getBoundingClientRect()),
        ringSide: root.getAttribute("data-ring-side"),
      };
    }, addr);
}

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Pixels inside the image's box (inset past its 4px radius) that are not the image's colour. */
async function foreignPixelsOverImage(page: Page, image: Box): Promise<number> {
  const inset = 4;
  const png = await page.screenshot({
    clip: {
      x: image.left + inset,
      y: image.top + inset,
      width: image.right - image.left - inset * 2,
      height: image.bottom - image.top - inset * 2,
    },
  });
  const { rgba } = decodePng(png);
  let foreign = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const d = Math.max(
      Math.abs(rgba[i] - IMAGE_RGB[0]),
      Math.abs(rgba[i + 1] - IMAGE_RGB[1]),
      Math.abs(rgba[i + 2] - IMAGE_RGB[2]),
    );
    if (d > 40) foreign++;
  }
  return foreign;
}

async function shot(page: Page, shell: number, name: string): Promise<void> {
  if (!SHOTS) return;
  await page.locator(".tlr-sec-editor-shell").nth(shell).screenshot({ path: `${SHOTS}/0348-${name}.png` });
}

const RING = "1px solid rgb(51, 51, 51)"; // the ring's colour and weight, unchanged (AC-6)

test.describe("BACKLOG-0348: the selection ring keeps to the text beside a floated image", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(120000);
    await provision(page.request);
  });

  for (const [shell, side] of [
    [0, "right"],
    [1, "left"],
  ] as const) {
    test(`desktop, image ${side}: h3, a paragraph beside it, and one that runs under it`, async ({ page }) => {
      await page.setViewportSize({ width: 1600, height: 1000 });
      await page.goto(`/workbench/${SLUG}/content`);
      await expect(page.locator(".tlr-sec-editor-shell").nth(2)).toBeVisible();

      // The picture Jony reviews, taken first so the unfixed tree has one too.
      await activate(page, shell, "c2");
      await shot(page, shell, `desktop-image-${side}`);

      for (const addr of ["c0", "c1", "c2"]) {
        await activate(page, shell, addr);
        const m = await measure(page, shell, addr);
        expect(m.float, `the image floats ${side} (band ${m.band})`).toBe(side);
        const image = m.image!;
        expect(m.border, `${addr}: the ring's colour and weight`).toBe(RING);

        // Every line of the element's text sits inside the ring (AC-2): an L, never a squeeze.
        for (const line of m.lines) {
          expect(line.left, `${addr}: a line starts inside the ring`).toBeGreaterThanOrEqual(m.ring.left);
          expect(line.right, `${addr}: a line ends inside the ring`).toBeLessThanOrEqual(m.ring.right);
        }

        const runsUnder = m.lines.some((l) => (side === "left" ? l.left < image.right : l.right > image.left));
        if (runsUnder) {
          // The ring's box has to span the column for the lines under the image; it is the
          // notch in it that keeps the picture clear, so the notch must exist.
          expect(m.clip, `${addr}: a paragraph under the image is ringed as an L`).not.toBe("none");
        } else {
          // Beside the image for its whole height: the ring's box itself sits in the text column.
          expect(overlaps(m.ring, image), `${addr}: ring ${JSON.stringify(m.ring)} vs image ${JSON.stringify(image)}`).toBe(
            false,
          );
          if (side === "left") expect(m.ring.left).toBeGreaterThan(image.right);
          else expect(m.ring.right).toBeLessThan(image.left);
        }

        // On image-left the tab attaches beside the picture, never on it (AC-3).
        if (side === "left") expect(m.tab.left, `${addr}: the controls tab clears the image`).toBeGreaterThan(image.right);

        // Nothing but the image is painted over the image: no ring, no tab, no edge.
        expect(await foreignPixelsOverImage(page, image), `${addr}: ring pixels over the image`).toBe(0);
      }
    });
  }

  // Cold review finding 1: the ring was measured only on a render, the reveal and a focus change.
  // A figure that changes size, side or height AFTER that left the ring where the image used to be.
  test("the ring follows the image: 400 → 600, the side toggle, mid-transition", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto(`/workbench/${SLUG}/content`);
    const shell = page.locator(".tlr-sec-editor-shell").nth(1); // image left
    await expect(page.locator(".tlr-sec-editor-shell").nth(2)).toBeVisible();
    await activate(page, 1, "c1");
    // Click the image: focus stays in the Section, so the paragraph keeps its ring.
    await shell.locator(".tlr-sec-figure img").click();
    await expect(shell.locator('[data-addr="c1"]')).toHaveAttribute("data-active");

    await shell.getByRole("button", { name: "600", exact: true }).click();
    await page.waitForTimeout(250); // past the 160 ms width transition
    let m = await measure(page, 1, "c1");
    expect(m.image!.right - m.image!.left, "the image is 600 wide").toBeCloseTo(600, 0);
    expect(m.ring.left - m.image!.right, "the ring sits mid-gap beside the wider image").toBeGreaterThanOrEqual(6);
    expect(await foreignPixelsOverImage(page, m.image!), "ring pixels over the 600 image").toBe(0);

    await shell.getByRole("button", { name: "Move image to the right" }).click();
    await page.waitForTimeout(250); // past the margin transition the side change runs
    m = await measure(page, 1, "c1");
    expect(m.float).toBe("right");
    expect(m.image!.left - m.ring.right, "the ring sits mid-gap beside the moved image").toBeGreaterThanOrEqual(6);
    expect(await foreignPixelsOverImage(page, m.image!), "ring pixels over the moved image").toBe(0);
  });

  test("the ring follows a late image: it lands after the paragraph is active", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    // Hold the editor's image rendition back, so the paragraph is ringed against a zero-height float.
    // HELD UNTIL RELEASED, not for a fixed time (v1.0.3 gate): the image is in the first viewport, so
    // it gates the `load` event that `goto` waits for, and a 2 s hold was spent inside `goto` itself
    // (route hit at +210 ms, goto back at +2212 ms) — the "late" image had landed before the check.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let holds = 0;
    await page.route(/\/api\/media\/[^/?]+\?w=/, async (route) => {
      holds++;
      await held;
      await route.continue();
    });
    await page.goto(`/workbench/${SLUG}/content`, { waitUntil: "domcontentloaded" });
    await expect(page.locator(".tlr-sec-editor-shell").nth(2)).toBeVisible();
    // `domcontentloaded` is earlier than `load`: wait until the paragraph has laid out lines.
    const c1 = page.locator(".tlr-sec-editor-shell").nth(1).locator('[data-addr="c1"]');
    await expect
      .poll(() => c1.evaluate((n) => { const r = document.createRange(); r.selectNodeContents(n); return [...r.getClientRects()].some((q) => q.width > 0); }))
      .toBe(true);
    const img = page.locator(".tlr-sec-editor-shell").nth(1).locator(".tlr-sec-figure img");
    await activate(page, 1, "c1");
    expect(holds, "the rendition request was held").toBeGreaterThan(0);
    expect(await img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), "still loading").toBe(false);
    release();
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth), { timeout: 10000 }).toBeGreaterThan(0);
    await page.waitForTimeout(250);
    const m = await measure(page, 1, "c1");
    expect(m.ring.left, "the ring clears the image that landed").toBeGreaterThan(m.image!.right);
    expect(await foreignPixelsOverImage(page, m.image!), "ring pixels over the late image").toBe(0);
  });

  test("phone: the image stacks, and the full-width ring stays off it", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/workbench/${SLUG}/content`);
    await expect(page.locator(".tlr-sec-editor-shell").nth(2)).toBeVisible();
    for (const shell of [0, 1]) {
      for (const addr of ["c0", "c2"]) {
        await activate(page, shell, addr);
        const m = await measure(page, shell, addr);
        expect(m.band, "the phone band").toMatch(/phone|inline/);
        expect(m.float).toBe("none");
        expect(m.border).toBe(RING);
        expect(m.ringSide, "no cut on a stacked image").toBeNull();
        expect(overlaps(m.ring, m.image!), `${addr}: ring vs stacked image`).toBe(false);
        // Full width, as the text is: the element's box plus the 5px ring inset.
        expect(Math.round(m.ring.left)).toBe(Math.round(m.element.left - 5));
        expect(Math.round(m.ring.right)).toBe(Math.round(m.element.right + 5));
        if (shell === 0 && addr === "c2" && SHOTS) {
          // The Workbench scrolls inside its own pane, so frame the ring's foot and the stacked image.
          await page.locator(".tlr-sec-editor-shell").nth(0).locator(".tlr-sec-figure").scrollIntoViewIfNeeded();
          await page.screenshot({ path: `${SHOTS}/0348-phone.png` });
        }
      }
    }
  });

  test("no image: the ring is unchanged, and keyboard focus still draws it (WCAG 2.4.7)", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto(`/workbench/${SLUG}/content`);
    const shell = 2;
    await expect(page.locator(".tlr-sec-editor-shell").nth(shell)).toBeVisible();
    for (const addr of ["c0", "c1", "c2"]) {
      await activate(page, shell, addr);
      const m = await measure(page, shell, addr);
      expect(m.image).toBeNull();
      expect(m.ringSide).toBeNull();
      expect(m.clip).toBe("none");
      expect(m.border).toBe(RING);
      expect(Math.round(m.ring.left)).toBe(Math.round(m.element.left - 5));
      expect(Math.round(m.ring.right)).toBe(Math.round(m.element.right + 5));
      expect(Math.round(m.ring.top)).toBe(Math.round(m.element.top - 5));
      expect(Math.round(m.ring.bottom)).toBe(Math.round(m.element.bottom + 5));
    }

    // Keyboard and assistive focus: no pointer, just focus() on the element, on the no-image
    // Section and then on image-left. The ring is drawn, in its own ink, clear of the picture.
    for (const [s, addr] of [
      [2, "c1"],
      [1, "c0"],
      [1, "c2"],
    ] as const) {
      const el = page.locator(".tlr-sec-editor-shell").nth(s).locator(`[data-addr="${addr}"]`);
      await el.focus();
      await expect(el).toHaveAttribute("data-active");
      await page.waitForTimeout(400);
      const k = await measure(page, s, addr);
      expect(k.border, `focus() on ${s}/${addr}`).toBe(RING);
      if (k.image) expect(await foreignPixelsOverImage(page, k.image), `focus() on ${s}/${addr}`).toBe(0);
    }
  });
});
