import { readFileSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import { expectOk } from "./expect-response";
import { decodePng, solidPng } from "./png";

// BACKLOG-0511: a footer photograph, and media addressed by a stable name.
//
//   1. The footer background image (Site settings) renders as a RENDITION sized for the footer,
//      under the house scrim, at 320, 768 and 1440, and every line of footer text reads at AA
//      over it. Proven twice: by axe's contrast rule, and by sampling the pixels behind each
//      line with the text hidden, because axe cannot measure text over an image (it reports
//      such nodes as "incomplete", never as a pass). The worst case is a pure white photograph.
//   2. Set from the Workbench (John, 2026-11-24): Site > Brand, choose, save, the public footer
//      shows it; remove, save, the footer is today's again, byte for byte.
//   3. A site layer's `url(/api/media/named/<alias>?w=1600)` loads: the gate's standard site layer
//      (docs/runbooks/local-gate.md, `.e2e-named-media`) points at the name, the alias is set in
//      the library's item panel, and the route answers 302, no-cache, to the uuid rendition.
//
// Hermetic (PQ-7): its own uploads, page and alias; the footer setting, the contact email and the
// fine print are read first and put back.

const FIXTURES = join(import.meta.dirname, "fixtures");
const PHOTO = readFileSync(join(FIXTURES, "video-cover-1920x1080.jpg"));
const ALIAS = "e2e-named-0511"; // the name the gate's standard site layer points at
const NAMED_PAGE = "e2e-named-media-0511";
const WIDTHS = [320, 768, 1440] as const;
const SHOTS = process.env.E2E_SHOTS_DIR; // Jony's screenshots, when a run asks for them

async function upload(
  request: APIRequestContext,
  name: string,
  buffer: Buffer,
  mimeType: string,
) {
  const res = await expectOk(
    await request.post("/api/media", {
      multipart: { file: { name, mimeType, buffer }, name },
    }),
    `could not upload ${name}`,
  );
  return (await res.json()) as { id: string; filename: string };
}

async function setFooterImage(request: APIRequestContext, id: string | null) {
  await expectOk(
    await request.put("/api/site-settings", {
      data: { footer_image_media_id: id ?? "" },
    }),
    "could not set the footer image",
  );
}

const footer = (page: Page) => page.locator("footer.tlr-site-footer");

/** WCAG relative luminance of an sRGB triple (0..255). */
function luminance([r, g, b]: number[]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
const ratio = (a: number, b: number) =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/**
 * The lowest contrast of any footer text against the lightest pixel behind it. Each text-bearing
 * element's box and its effective colour (its own colour, faded by every ancestor's opacity) are
 * read, the text is hidden through the CSSOM (no stylesheet: the CSP allows neither), the footer
 * is screenshotted, and each box's lightest pixel is the background the text must beat. For light
 * text the lightest pixel is the worst case.
 */
async function footerTextContrast(
  page: Page,
): Promise<{ min: number; at: string; lines: number }> {
  const el = footer(page);
  const items = await el.evaluate((root) => {
    const out: {
      text: string;
      x: number;
      y: number;
      w: number;
      h: number;
      rgb: number[];
      a: number;
    }[] = [];
    const base = root.getBoundingClientRect();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const seen = new Set<Element>();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const parent = n.parentElement;
      if (!parent || seen.has(parent) || !(n.textContent ?? "").trim())
        continue;
      seen.add(parent);
      const r = parent.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(parent);
      const rgb = (cs.color.match(/[\d.]+/g) ?? []).map(Number);
      let a = rgb[3] ?? 1;
      for (
        let p: Element | null = parent;
        p && p !== root.parentElement;
        p = p.parentElement
      ) {
        a *= Number(getComputedStyle(p).opacity);
      }
      out.push({
        text: (n.textContent ?? "").trim().slice(0, 40),
        x: r.x - base.x,
        y: r.y - base.y,
        w: r.width,
        h: r.height,
        rgb: rgb.slice(0, 3),
        a,
      });
    }
    for (const p of seen) {
      (p as HTMLElement).style.setProperty("color", "transparent", "important");
      (p as HTMLElement).style.setProperty("text-shadow", "none", "important");
    }
    return out;
  });
  const shot = decodePng(await el.screenshot({ animations: "disabled" }));
  const box = await el.boundingBox();
  const scale = shot.width / (box?.width ?? shot.width);
  let min = Infinity;
  let at = "";
  for (const it of items) {
    let lightest = -1;
    let bg = [0, 0, 0];
    const x0 = Math.max(0, Math.floor(it.x * scale));
    const y0 = Math.max(0, Math.floor(it.y * scale));
    const x1 = Math.min(shot.width, Math.ceil((it.x + it.w) * scale));
    const y1 = Math.min(shot.height, Math.ceil((it.y + it.h) * scale));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * shot.width + x) * 4;
        const px = [shot.rgba[i], shot.rgba[i + 1], shot.rgba[i + 2]];
        const l = luminance(px);
        if (l > lightest) [lightest, bg] = [l, px];
      }
    }
    // The text as painted: its colour at its effective alpha over that pixel.
    const fg = it.rgb.map((c, k) => it.a * c + (1 - it.a) * bg[k]);
    const c = ratio(luminance(fg), lightest);
    if (c < min) [min, at] = [c, it.text];
  }
  // Put the text back for whatever looks next.
  await el.evaluate((root) =>
    root.querySelectorAll<HTMLElement>("*").forEach((p) => {
      p.style.removeProperty("color");
      p.style.removeProperty("text-shadow");
    }),
  );
  return { min, at, lines: items.length };
}

async function axeFooterContrast(page: Page) {
  const result = await new AxeBuilder({ page })
    .include("footer.tlr-site-footer")
    .withRules(["color-contrast"])
    .analyze();
  return result;
}

/** The footer's computed background, once its rendition has loaded. */
async function expectFooterRendition(page: Page, mediaId: string) {
  const bg = await footer(page).evaluate(
    (el) => getComputedStyle(el).backgroundImage,
  );
  // A rendition (?w=), never the stored original; the scrim layer comes first.
  expect(bg).toMatch(new RegExp(`/api/media/${mediaId}\\?w=(600|900|1600)`));
  expect(bg).toContain("linear-gradient");
  const url = bg.match(/url\("([^"]+)"\)/)?.[1];
  expect(url, bg).toBeTruthy();
  const res = await page.request.get(url as string, {
    headers: { accept: "image/avif,image/webp" },
  });
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toMatch(/^image\/(webp|avif)$/);
  return url as string;
}

test.describe("BACKLOG-0511 the footer image", () => {
  test.describe.configure({ mode: "serial" });
  let restore: Record<string, unknown> = {};
  let photo = "";
  let white = "";

  test.beforeAll(async ({ request }) => {
    const s = await (await request.get("/api/site-settings")).json();
    restore = {
      footer_image_media_id: s.footer_image_media_id ?? "",
      contact_email: s.contact_email ?? "",
      footer_text: s.footer_text ?? null,
    };
    photo = (
      await upload(
        request,
        `e2e-footer-photo-${Date.now()}.jpg`,
        PHOTO,
        "image/jpeg",
      )
    ).id;
    // The worst case for light text: a photograph that is white everywhere.
    white = (
      await upload(
        request,
        `e2e-footer-white-${Date.now()}.png`,
        solidPng(2000, 600, [255, 255, 255]),
        "image/png",
      )
    ).id;
    // Text in every footer region the setting must keep readable.
    await expectOk(
      await request.put("/api/site-settings", {
        data: {
          contact_email: "hello@example.test",
          footer_text: {
            title: "The fine print",
            columns: [["A column of small print."]],
            lines: ["A full width line."],
          },
        },
      }),
      "could not set the footer text",
    );
  });

  test.afterAll(async ({ request }) => {
    await request.put("/api/site-settings", { data: restore });
  });

  for (const width of WIDTHS) {
    test(`a photograph behind the footer at ${width}px: a rendition, under the scrim, text at AA`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await setFooterImage(page.request, photo);
      await page.goto("/", { waitUntil: "networkidle" });
      await footer(page).scrollIntoViewIfNeeded();
      const url = await expectFooterRendition(page, photo);
      // Sized for the footer: the phone takes the small rung, the desktop the large.
      expect(url).toContain(
        width < 600 ? "w=600" : width <= 900 ? "w=900" : "w=1600",
      );
      if (SHOTS)
        await footer(page).screenshot({
          path: join(SHOTS, `footer-photo-${width}.png`),
        });

      const axe = await axeFooterContrast(page);
      expect(axe.violations, JSON.stringify(axe.violations, null, 2)).toEqual(
        [],
      );
      const measured = await footerTextContrast(page);
      expect(measured.lines).toBeGreaterThan(3);
      expect(measured.min, `lowest: "${measured.at}"`).toBeGreaterThanOrEqual(
        4.5,
      );

      // The worst photograph there is still leaves every line readable.
      await setFooterImage(page.request, white);
      await page.goto("/", { waitUntil: "networkidle" });
      await expectFooterRendition(page, white);
      const worst = await footerTextContrast(page);
      expect(
        worst.min,
        `lowest over white: "${worst.at}"`,
      ).toBeGreaterThanOrEqual(4.5);
    });
  }

  test("no setting is today's footer: no image, no scrim, the brand band", async ({
    page,
  }) => {
    await setFooterImage(page.request, null);
    await page.goto("/");
    const bg = await footer(page).evaluate(
      (el) => getComputedStyle(el).backgroundImage,
    );
    expect(bg).toBe("none");
    expect(await page.locator("head style").first().innerHTML()).not.toContain(
      "footer",
    );
  });
});

test.describe("BACKLOG-0511 the footer image, set in the Workbench", () => {
  test.describe.configure({ mode: "serial" });
  let restore = "";
  let item = { id: "", filename: "" };

  test.beforeAll(async ({ request }) => {
    restore =
      (await (await request.get("/api/site-settings")).json())
        .footer_image_media_id ?? "";
    await setFooterImage(request, null);
    item = await upload(
      request,
      `e2e-footer-wb-${Date.now()}.jpg`,
      PHOTO,
      "image/jpeg",
    );
  });

  test.afterAll(async ({ request }) => {
    await setFooterImage(request, restore || null);
  });

  test("choose, save, the footer shows it; remove, save, the footer is today's", async ({
    page,
  }) => {
    test.setTimeout(90000);
    await page.goto("/");
    const today = await footer(page).evaluate((el) => el.outerHTML);
    const todayHead = await page.locator("head style").first().innerHTML();

    await page.goto("/workbench/site/brand");
    const field = page.getByRole("group", { name: "Footer image" });
    await expect(field).toContainText("dark overlay");
    await field.getByRole("button", { name: "Add footer image" }).click();
    const picker = page.getByRole("listbox", {
      name: /choose an image from the library/i,
    });
    await picker
      .getByRole("option", { name: new RegExp(item.filename) })
      .first()
      .click();
    const saved = page.waitForResponse(
      (r) =>
        r.url().includes("/workbench/site") && r.request().method() === "PUT",
    );
    await page.getByRole("button", { name: /^use image$/i }).click();
    expect((await saved).status()).toBe(200);
    // The preview is the footer's own: the rendition under the scrim.
    await expect(field.locator(".tlr-image-control-frame")).toHaveAttribute(
      "style",
      new RegExp(`/api/media/${item.id}\\?w=600`),
    );
    await expect(field.getByRole("button", { name: "Change" })).toBeVisible();

    await page.goto("/", { waitUntil: "networkidle" });
    await expectFooterRendition(page, item.id);
    const axe = await axeFooterContrast(page);
    expect(axe.violations, JSON.stringify(axe.violations, null, 2)).toEqual([]);
    const measured = await footerTextContrast(page);
    expect(measured.min, `lowest: "${measured.at}"`).toBeGreaterThanOrEqual(
      4.5,
    );

    await page.goto("/workbench/site/brand");
    const removed = page.waitForResponse(
      (r) =>
        r.url().includes("/workbench/site") && r.request().method() === "PUT",
    );
    await page
      .getByRole("group", { name: "Footer image" })
      .getByRole("button", { name: "Remove footer image" })
      .click();
    expect((await removed).status()).toBe(200);
    await expect(
      page
        .getByRole("group", { name: "Footer image" })
        .getByRole("button", { name: "Add footer image" }),
    ).toBeVisible();

    await page.goto("/");
    expect(await footer(page).evaluate((el) => el.outerHTML)).toBe(today);
    expect(await page.locator("head style").first().innerHTML()).toBe(
      todayHead,
    );
  });

  for (const width of WIDTHS) {
    test(`the control at ${width}px, for Jony`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await setFooterImage(page.request, item.id);
      await page.goto("/workbench/site/brand");
      const field = page.getByRole("group", { name: "Footer image" });
      await expect(field.locator(".tlr-image-control-frame")).toBeVisible();
      // No sideways scroll at a phone's width (PQ house canon: 320px).
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      if (SHOTS)
        await field.screenshot({
          path: join(SHOTS, `footer-control-${width}.png`),
        });
    });
  }
});

test("a site layer's url(/api/media/named/<alias>?w=1600) loads the named rendition", async ({
  page,
}) => {
  test.setTimeout(90000);
  const request = page.request;
  // Hermetic: free the name if an earlier run left it on another item.
  const library = (await (await request.get("/api/media")).json()) as {
    id: string;
    alias?: string | null;
  }[];
  for (const m of library.filter((x) => x.alias === ALIAS)) {
    await expectOk(
      await request.patch(`/api/media/${m.id}`, { data: { alias: null } }),
      "free the alias",
    );
  }
  if (
    (await request.get(`/api/pages/${NAMED_PAGE}?preview=1`)).status() === 404
  ) {
    await expectOk(
      await request.post("/api/pages", {
        data: {
          slug: NAMED_PAGE,
          title: NAMED_PAGE,
          html: "",
          js: "",
          scss: "",
          nav_area: "private",
        },
      }),
      "create the page",
    );
  }
  await expectOk(
    await request.put(`/api/pages/${NAMED_PAGE}`, {
      data: {
        title: "E2E Named Media",
        html: '<div class="e2e-named-media"></div>',
        js: "",
        scss: "",
        content_mode: "code",
        status: "published",
      },
    }),
    "publish the page",
  );
  const named = await upload(
    request,
    `e2e-named-${Date.now()}.jpg`,
    PHOTO,
    "image/jpeg",
  );

  // Named where the image lives: the library card's Stable name, which says what naming does.
  await page.goto(`/workbench/${NAMED_PAGE}/media/images`);
  await page
    .getByRole("searchbox", { name: "Search images" })
    .fill(named.filename);
  const field = page.locator("details", { hasText: "Stable name" });
  await field.locator("summary").click();
  await expect(field).toContainText("Naming an image publishes it");
  await field.getByRole("textbox", { name: "Name", exact: true }).fill(ALIAS);
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/api/media/${named.id}`) &&
      r.request().method() === "PATCH",
  );
  await field.getByRole("button", { name: "Save" }).click();
  expect((await saved).status()).toBe(200);
  await expect(field.locator("code")).toHaveText(
    `/api/media/named/${ALIAS}?w=1600`,
  );
  if (SHOTS)
    await page
      .locator("li", { has: field })
      .screenshot({ path: join(SHOTS, "library-stable-name.png") });

  const hop = await request.get(`/api/media/named/${ALIAS}?w=1600`, {
    maxRedirects: 0,
  });
  expect(hop.status()).toBe(302);
  expect(hop.headers()["cache-control"]).toBe("no-cache");
  // The current uuid URL, the one the library reports (`{slug}-{uuid}.{ext}`), with the rendition.
  expect(hop.headers()["location"]).toMatch(
    new RegExp(`^/api/media/([a-z0-9-]+-)?${named.id}\\.jpg\\?w=1600$`),
  );
  // Never the original: no rendition asked for is no redirect at all.
  expect(
    (
      await request.get(`/api/media/named/${ALIAS}`, { maxRedirects: 0 })
    ).status(),
  ).toBe(400);

  const loaded = page.waitForResponse(
    (r) => r.url().includes(`${named.id}.jpg?w=1600`) && r.status() === 200,
  );
  await page.goto(`/${NAMED_PAGE}`);
  const res = await loaded;
  expect(res.headers()["content-type"]).toMatch(/^image\/(webp|avif)$/);
  const bg = await page
    .locator(".e2e-named-media")
    .evaluate((el) => getComputedStyle(el).backgroundImage);
  expect(bg).toContain(`/api/media/named/${ALIAS}?w=1600`);
});
