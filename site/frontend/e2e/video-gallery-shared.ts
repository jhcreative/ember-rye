/**
 * The video gallery's e2e harness (BACKLOG-0393), shared by the two specs that pin it:
 *
 *   video-gallery.spec.ts        — the desktop engine, every AC at 1440×900, 1280×720 and 390×844,
 *                                  the editor, the caps and Jony's screens
 *   video-gallery-phone.spec.ts  — the same checks a phone can answer, on the phone projects
 *                                  (webkit-mobile = iPhone 14, chromium-mobile = Pixel 7) and on
 *                                  chromium at 390
 *
 * Two files rather than skips: the phone projects run only the phone file, so nothing in either
 * file needs a `test.skip` to say "not on this device" (scripts/check-suppressions.py).
 *
 * The example content is the DEMO series (plan §10): their own frames as covers, their series
 * titles. They are not on YouTube yet, so every id here is a CLEARLY-MARKED PLACEHOLDER
 * (`TLR-DEMO-nn`, `TLR-SHRT-nn`, `TLR-REEL-R1`): valid in shape, real nowhere. And no test reaches
 * YouTube: each visitor context answers youtube-nocookie with an empty page and i.ytimg with a local
 * frame. A routed request is still a REQUEST, so `page.on("request")` sees every attempt — the
 * network assertions read what the page asked for, not what came back.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test, type APIRequestContext, type Browser, type Page, type Request } from "@playwright/test";

import { expectNoSeriousA11yViolations } from "./axe";

export const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./fixtures/video-gallery/${name}`, import.meta.url)));

// The series (ruling 39; DEMO-09's own story; the SOUNDCHECK reel) — placeholder ids, marked.
export const WIDE = [
  ["TLR-DEMO-01", "Tailor Publishing", "01-publishing.16x9.jpg"],
  ["TLR-DEMO-02", "Tailor Editing", "02-editing.16x9.jpg"],
  ["TLR-DEMO-03", "Tailor Ecommerce", "03-ecommerce.16x9.jpg"],
  ["TLR-DEMO-4_", "Tailor Integrations", "04-integrations.16x9.jpg"],
  ["TLR-DEMO-06", "Tailor Build", "06-build.16x9.jpg"],
  ["TLR-DEMO-07", "Fast everywhere", "07-fast-everywhere.16x9.jpg"],
  ["TLR-DEMO-09", "Tailor Audience", "09-audience.16x9.jpg"],
] as const;
export const TALL = [
  ["TLR-SHRT-01", "Tailor Publishing", "01-publishing.9x16.jpg"],
  ["TLR-SHRT-02", "Tailor Editing", "02-editing.9x16.jpg"],
  ["TLR-SHRT-4_", "Tailor Integrations", "04-integrations.9x16.jpg"],
  ["TLR-SHRT-07", "Fast everywhere", "07-fast-everywhere.9x16.jpg"],
  ["TLR-REEL-R1", "SOUNDCHECK", "soundcheck.9x16.jpg"],
] as const;
export type FilmSet = typeof WIDE | typeof TALL;

export const WIDE_COVERED = "e2e-vg-wide";
export const WIDE_BARE = "e2e-vg-wide-bare";
export const TALL_COVERED = "e2e-vg-tall";
export const TALL_BARE = "e2e-vg-tall-bare";
// BACKLOG-0433 — the same films as a grid.
export const WIDE_GRID = "e2e-vg-wide-grid";
export const TALL_GRID = "e2e-vg-tall-grid";

export const DESKTOP = { width: 1280, height: 720 };
export const PHONE = { width: 390, height: 844 };

const THIRD_PARTY = /youtube\.com|youtube-nocookie\.com|ytimg\.com|googlevideo\.com/;
// Transparent, like a player frame before YouTube's first paint: the screens then show the stage as
// a reader sees it in the moment after the press (the pressed frame's poster, held under the player).
const STUB_FRAME = "<!doctype html><title>stub</title><body style='margin:0;background:transparent'></body>";

async function upload(request: APIRequestContext, file: string): Promise<string> {
  const res = await request.post("/api/media", {
    multipart: {
      file: { name: file, mimeType: "image/jpeg", buffer: fixture(file) },
      name: `e2e-vg-${Date.now()}-${file}`,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).id as string;
}

/** Create (or reset) a private, published Blocks page holding exactly these blocks. */
export async function putPage(request: APIRequestContext, slug: string, blocks: unknown[]) {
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

const films = (set: FilmSet, covers: Record<string, string> | null) =>
  set.map(([youtube_id, title, file]) => ({ youtube_id, title, caption: null, cover_media_id: covers ? covers[file] : null }));

/** The four example pages: both aspects, with their covers and without (PQ-7: rewritten each run).
 *  The covers are uploaded ONCE per instance (0393 cold review L-10): a later run, spec or project
 *  finds them in the library by filename, so a full Tier 3 adds twelve media rows, not forty-eight. */
export async function seedGalleryPages(request: APIRequestContext) {
  const library = await request.get("/api/media");
  expect(library.ok(), await library.text()).toBeTruthy();
  const have = new Map(((await library.json()) as Array<{ id: string; filename: string }>).map((m) => [m.filename, m.id]));
  const covers: Record<string, string> = {};
  for (const [, , file] of [...WIDE, ...TALL]) covers[file] = have.get(file) ?? (await upload(request, file));
  await putPage(request, WIDE_COVERED, [
    { type: "video_gallery", aspect: "16:9", title: "The DEMO series", items: films(WIDE, covers) },
  ]);
  await putPage(request, WIDE_BARE, [{ type: "video_gallery", aspect: "16:9", items: films(WIDE, null) }]);
  await putPage(request, TALL_COVERED, [
    { type: "video_gallery", aspect: "9:16", title: "The series, in Shorts", items: films(TALL, covers) },
  ]);
  await putPage(request, TALL_BARE, [
    { type: "video_gallery", aspect: "9:16", title: "Shorts, no covers", items: films(TALL, null) },
  ]);
  await putPage(request, WIDE_GRID, [
    { type: "video_gallery", aspect: "16:9", layout: "grid", title: "The DEMO series, a grid", items: films(WIDE, covers) },
  ]);
  await putPage(request, TALL_GRID, [
    { type: "video_gallery", aspect: "9:16", layout: "grid", title: "Shorts, a grid", items: films(TALL, covers) },
  ]);
}

export type Visitor = { page: Page; requests: Request[]; close: () => Promise<void> };

/** A visitor: no session, this screen, every request recorded, YouTube answered locally. On a
 *  phone project the visitor is that phone (touch, the mobile viewport rules). */
export async function visitor(
  browser: Browser,
  viewport: { width: number; height: number },
  opts: { javaScriptEnabled?: boolean; deviceScaleFactor?: number } = {},
): Promise<Visitor> {
  const project = test.info().project.use;
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport,
    deviceScaleFactor: opts.deviceScaleFactor ?? 1,
    javaScriptEnabled: opts.javaScriptEnabled ?? true,
    isMobile: project.isMobile,
    hasTouch: project.hasTouch,
  });
  await context.route(/^https:\/\/www\.youtube-nocookie\.com\//, (r) =>
    r.fulfill({ status: 200, contentType: "text/html", body: STUB_FRAME }),
  );
  await context.route(/^https:\/\/i\.ytimg\.com\//, (r) =>
    r.fulfill({ status: 200, contentType: "image/jpeg", body: fixture("06-build.16x9.jpg") }),
  );
  const page = await context.newPage();
  const requests: Request[] = [];
  page.on("request", (r) => requests.push(r));
  return { page, requests, close: () => context.close() };
}

// ── The checks, one per acceptance row; each spec decides where it runs them ────────────────

/** AC-1: no iframe at rest; third-party requests none (covers, or a 9:16 black stage) or posters. */
export async function checkRest(v: Visitor, slug: string, expectThird: "none" | "posters") {
  await v.page.goto(`/${slug}`);
  await v.page.waitForLoadState("networkidle");
  await expect(v.page.locator(".tlr-video-play")).not.toHaveCount(0);
  await expect(v.page.locator("iframe")).toHaveCount(0);
  const third = v.requests.map((r) => r.url()).filter((u) => THIRD_PARTY.test(u));
  if (expectThird === "none") expect(third, third.join("\n")).toEqual([]);
  else {
    expect(third.length, "the posters were asked for").toBeGreaterThan(0);
    expect(third.every((u) => u.startsWith("https://i.ytimg.com/vi/")), third.join("\n")).toBe(true);
  }
}

/** AC-2: the shared rail — arrows hidden at the ends, a press moves one whole frame and snaps. */
export async function checkRail(v: Visitor) {
  await v.page.goto(`/${WIDE_COVERED}`);
  const track = v.page.locator(".tlr-video-gallery-track");
  const prev = v.page.locator(".tlr-video-gallery .tlr-slider-arrow--prev");
  const next = v.page.locator(".tlr-video-gallery .tlr-slider-arrow--next");
  await expect(next).toBeVisible(); // slider-enhance revealed it: seven films overflow
  await expect(prev).toHaveClass(/is-hidden/);
  const step = await v.page
    .locator(".tlr-video-gallery-item")
    .first()
    .evaluate((li) => li.getBoundingClientRect().width + parseFloat(getComputedStyle(li.parentElement!).columnGap));
  await next.click();
  await expect.poll(() => track.evaluate((t) => t.scrollLeft)).toBeGreaterThan(step - 2);
  await expect(prev).not.toHaveClass(/is-hidden/);
  // Settled on a whole frame: the scroll offset is a whole number of steps (snap, AC-2).
  await expect
    .poll(async () => {
      const left = await track.evaluate((t) => t.scrollLeft);
      return Math.abs(left / step - Math.round(left / step)) * step;
    })
    .toBeLessThan(2);
  await track.evaluate((t) => t.scrollTo({ left: t.scrollWidth, behavior: "auto" }));
  await expect(next).toHaveClass(/is-hidden/);
}

/** BACKLOG-0495 (replacing 0446 AC-3): each visible arrow's vertical centre equals the frames', at
 *  rest and after one press. */
export async function checkArrowPlacement(v: Visitor, slug: string) {
  await v.page.goto(`/${slug}`);
  const next = v.page.locator(".tlr-video-gallery .tlr-slider-arrow--next");
  await expect(next).toBeVisible();
  const measure = () =>
    v.page.locator(".tlr-video-gallery").first().evaluate((el) => {
      const box = (n: Element) => n.getBoundingClientRect();
      const frame = box(el.querySelector(".tlr-video-frame")!);
      const middle = (r: DOMRect) => r.top + r.height / 2;
      const arrows = [...el.querySelectorAll(".tlr-slider-arrow:not(.is-hidden)")].map(box);
      return arrows.map((a) => middle(a) - middle(frame));
    });
  for (const step of ["rest", "after a press"]) {
    if (step !== "rest") {
      await next.click();
      await expect(v.page.locator(".tlr-video-gallery .tlr-slider-arrow--prev")).not.toHaveClass(/is-hidden/);
    }
    const arrows = await measure();
    expect(arrows.length, `${slug} ${step}: an arrow shows`).toBeGreaterThan(0);
    for (const off of arrows) {
      expect(Math.abs(off), `${slug} ${step}: at the frames' vertical centre (off by ${off}px)`).toBeLessThanOrEqual(1);
    }
  }
}

// [aspect ratio w/h, vh cap, px minimum] — John's caps, Jony's minimums (plan §3).
const SIZE = { "16:9": [16 / 9, 0.3, 216], "9:16": [9 / 16, 0.4, 288] } as const;

/** AC-3: every frame is its aspect within 1px, at max(minimum, cap × vh) unless the column (86%)
 *  is narrower. */
export async function checkAspect(v: Visitor, slug: string, aspect: "16:9" | "9:16", vh: number) {
  await v.page.goto(`/${slug}`);
  const [ratio, cap, min] = SIZE[aspect];
  const trackW = (await v.page.locator(".tlr-video-gallery-track").boundingBox())!.width;
  const frames = await v.page.locator(".tlr-video-gallery .tlr-video-frame").evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect()).map((r) => ({ w: r.width, h: r.height })),
  );
  expect(frames.length).toBeGreaterThan(1);
  const want = Math.min(Math.max(min, cap * vh), (0.86 * trackW) / ratio);
  for (const f of frames) {
    expect(Math.abs(f.w - f.h * ratio), `frame ${f.w}×${f.h} is ${aspect}`).toBeLessThanOrEqual(1);
    expect(Math.abs(f.h - want), `frame height ${f.h}, want ${want}`).toBeLessThanOrEqual(1);
  }
}

/** AC-4/AC-5: a press opens the film enlarged, from nocookie with ADR-0035's sandbox and allow;
 *  Escape stops it and returns focus. `lockProof` is how the locked page is shown: a wheel on a
 *  desktop; on a phone (no wheel to drive) the lock itself, the modal covering the viewport. */
export async function checkLightbox(v: Visitor, slug: string, set: FilmSet, aspect: "16:9" | "9:16", lockProof: "wheel" | "lock") {
  await v.page.goto(`/${slug}`);
  const [id, title] = set[1];
  const play = v.page.getByRole("button", { name: `Play video: ${title}` });
  await play.click();

  const dialog = v.page.locator("dialog.tlr-video-lightbox");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-label", title);
  await expect(dialog).toHaveAttribute("data-aspect", aspect);
  // Focus on the ✕, not in the player: measured, Chromium gives Escape to the cross-origin frame
  // when focus is inside it, and the dialog never hears it (video-lightbox.ts, ADR-0112 item 13).
  await expect(v.page.getByRole("button", { name: "Close" })).toBeFocused();
  const iframe = v.page.locator("iframe");
  await expect(iframe).toHaveCount(1); // one film, anywhere on the page
  const src = (await iframe.getAttribute("src")) ?? "";
  expect(src.startsWith(`https://www.youtube-nocookie.com/embed/${id}?autoplay=1&origin=`), src).toBe(true);
  expect(src).not.toContain("enablejsapi");
  await expect(iframe).toHaveAttribute("title", title);
  await expect(iframe).toHaveAttribute(
    "sandbox",
    "allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox",
  );
  await expect(iframe).toHaveAttribute("allow", "autoplay; encrypted-media; picture-in-picture; fullscreen");
  // The stage keeps the gallery's aspect, enlarged past the frame it came from.
  const stage = (await v.page.locator(".tlr-video-lightbox-stage").boundingBox())!;
  const ratio = aspect === "16:9" ? 16 / 9 : 9 / 16;
  expect(Math.abs(stage.width - stage.height * ratio)).toBeLessThanOrEqual(1);
  const frame = (await v.page.locator(".tlr-video-gallery .tlr-video-frame").nth(1).boundingBox())!;
  expect(stage.height).toBeGreaterThan(frame.height);

  // The page does not scroll behind it.
  expect(await v.page.evaluate(() => document.documentElement.style.overflow)).toBe("hidden");
  if (lockProof === "wheel") {
    const y = await v.page.evaluate(() => window.scrollY);
    await v.page.mouse.wheel(0, 600);
    expect(await v.page.evaluate(() => window.scrollY)).toBe(y);
  }

  // Escape closes it: no film left playing, focus back on the slide it came from.
  await v.page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(v.page.locator("iframe")).toHaveCount(0);
  await expect(play).toBeFocused();
  expect(await v.page.evaluate(() => document.documentElement.style.overflow)).toBe("");
}

/** AC-5: ✕ closes the same way, and the next film replaces the last — never two. */
export async function checkCloseAndNext(v: Visitor) {
  await v.page.goto(`/${WIDE_COVERED}`);
  const first = v.page.getByRole("button", { name: `Play video: ${WIDE[0][1]}` });
  await first.click();
  await v.page.getByRole("button", { name: "Close" }).click();
  await expect(v.page.locator("dialog.tlr-video-lightbox")).toBeHidden();
  await expect(v.page.locator("iframe")).toHaveCount(0);
  await expect(first).toBeFocused();

  const second = v.page.getByRole("button", { name: `Play video: ${WIDE[2][1]}` });
  await second.click();
  await expect(v.page.locator("iframe")).toHaveCount(1);
  expect(await v.page.locator("iframe").getAttribute("src")).toContain(`/embed/${WIDE[2][0]}?`);
  await expect(v.page.locator("dialog.tlr-video-lightbox")).toHaveCount(1); // one dialog, reused
}

/** AC-8: each frame is the player's — square black stage, a 64px chip — and the 9:16 fallback is
 *  titled, never a cropped 4:3 thumbnail. */
export async function checkForm(v: Visitor) {
  await v.page.goto(`/${TALL_BARE}`);
  const frame = v.page.locator(".tlr-video-gallery .tlr-video-frame").first();
  expect(await frame.evaluate((el) => getComputedStyle(el).borderRadius)).toBe("0px");
  expect(await frame.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(0, 0, 0)");
  const chip = (await v.page.locator(".tlr-video-gallery .tlr-video-play-glyph").first().boundingBox())!;
  expect([chip.width, chip.height]).toEqual([64, 64]);
  await expect(frame.locator("img")).toHaveCount(0);
  await expect(frame.locator(".tlr-video-gallery-stage-title")).toHaveText(TALL[0][1]);
}

/** AC-8: no serious axe violations at rest and with the lightbox open. */
export async function checkAxe(v: Visitor, slug: string) {
  await v.page.goto(`/${slug}`);
  await expectNoSeriousA11yViolations(v.page, ".tlr-video-gallery", { publicPage: true });
  await v.page.locator(".tlr-video-gallery .tlr-video-play").first().click();
  await expect(v.page.locator("dialog.tlr-video-lightbox")).toBeVisible();
  await expectNoSeriousA11yViolations(v.page, "dialog.tlr-video-lightbox");
}


/** BACKLOG-0433: a grid lays out `cols` films a row (John: "like the image grid" — 16:9 three on a
 *  desktop and one on a phone, 9:16 four and two), every frame its aspect, no rail and no arrows,
 *  and a press opens the lightbox as on the rail. */
export async function checkGrid(v: Visitor, slug: string, aspect: "16:9" | "9:16", cols: number) {
  await v.page.goto(`/${slug}`);
  const grid = v.page.locator("ul.tlr-video-gallery-grid");
  await expect(grid).toHaveCount(1);
  await expect(v.page.locator(".tlr-video-gallery .tlr-slider-arrow")).toHaveCount(0);
  await expect(v.page.locator(".tlr-video-gallery-track")).toHaveCount(0);
  const frames = await v.page.locator(".tlr-video-gallery-grid .tlr-video-frame").evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect()).map((r) => ({ top: Math.round(r.top), w: r.width, h: r.height })),
  );
  const firstRow = frames.filter((f) => Math.abs(f.top - frames[0].top) <= 1);
  expect(firstRow.length, `films on the first row at ${v.page.viewportSize()!.width}px`).toBe(cols);
  const ratio = aspect === "16:9" ? 16 / 9 : 9 / 16;
  for (const f of frames) expect(Math.abs(f.w - f.h * ratio), `frame ${f.w}×${f.h} is ${aspect}`).toBeLessThanOrEqual(1);
  // Nothing sideways: the grid fits its column.
  expect(await v.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await v.page.locator(".tlr-video-gallery-grid .tlr-video-play").nth(1).click();
  await expect(v.page.locator("dialog.tlr-video-lightbox")).toBeVisible();
  await expect(v.page.locator("dialog.tlr-video-lightbox")).toHaveAttribute("data-aspect", aspect);
  await expect(v.page.locator("iframe")).toHaveCount(1);
  await v.page.keyboard.press("Escape");
  await expect(v.page.locator("iframe")).toHaveCount(0);
}

// ── BACKLOG-0447: a film's name without its caption, and the page that features it ─────────────
export const SEARCH_PAGE = "e2e-vg-0447";
/** The published page the films feature (AC-5). `putPage` titles a page with its slug. */
export const WATCH_TARGET = "e2e-vg-0447-watch";
/** An address that is no published page: the link must stay off the public page. */
export const GONE = "e2e-vg-0447-gone";
const SEARCH_TOLD = { description: "A film from the DEMO series.", upload_date: "2026-10-16" };

/** The 0447 page: three titled films with the caption off (as a new film is born), the first
 *  featured in a published page, the second in an address that resolves to none, plus a fourth
 *  film with no title (it saves, and states no VideoObject). */
export async function seedSearchPages(request: APIRequestContext) {
  await putPage(request, WATCH_TARGET, [{ type: "video", youtube_id: TALL[0][0], title: TALL[0][1], ...SEARCH_TOLD }]);
  await putPage(request, SEARCH_PAGE, [
    {
      type: "video_gallery",
      aspect: "9:16",
      title: "Watch",
      items: [
        { youtube_id: TALL[0][0], title: TALL[0][1], show_title: false, featured_in: WATCH_TARGET, ...SEARCH_TOLD },
        { youtube_id: TALL[1][0], title: TALL[1][1], show_title: false, featured_in: GONE, ...SEARCH_TOLD },
        { youtube_id: TALL[2][0], title: TALL[2][1], show_title: false, ...SEARCH_TOLD },
        { youtube_id: TALL[3][0], title: null, ...SEARCH_TOLD },
      ],
    },
  ]);
}

/** AC-1 + AC-5 on the public page, as a visitor reads it. */
export async function checkNameWithoutCaption(v: Visitor) {
  await v.page.goto(`/${SEARCH_PAGE}`);
  const gallery = v.page.locator(".tlr-video-gallery");
  // AC-1: no title prints under any frame, and each titled film is still named on its button.
  await expect(gallery.locator(".tlr-video-gallery-film")).toHaveCount(0);
  for (const [, title] of TALL.slice(0, 3)) {
    await expect(gallery.getByRole("button", { name: `Play video: ${title}` })).toHaveCount(1);
  }
  await expect(gallery.getByRole("button", { name: "Play video", exact: true })).toHaveCount(1); // the untitled one
  // AC-5: one "Watch & read", to the published page; the unresolved address renders nothing.
  const watch = gallery.getByRole("link", { name: /^Watch & read/ });
  await expect(watch).toHaveCount(1);
  await expect(watch).toHaveAccessibleName(`Watch & read: ${WATCH_TARGET}`);
  await expect(watch).toHaveAttribute("href", `/${WATCH_TARGET}`);
  await expect(v.page.locator(`a[href*="${GONE}"]`)).toHaveCount(0);
  // The JSON-LD: three VideoObjects (the untitled film states none); only the first carries a url.
  const docs = (await v.page.locator('script[type="application/ld+json"]').allTextContents()).map((t) => JSON.parse(t));
  const list = docs.find((d) => d["@type"] === "ItemList" && d.name === "Watch");
  expect(list.itemListElement.map((li: { position: number }) => li.position)).toEqual([1, 2, 3]);
  expect(list.itemListElement[0].item.url).toMatch(new RegExp(`/${WATCH_TARGET}$`));
  expect(list.itemListElement[1].item.url).toBeUndefined();
  // A press on the link goes to the page; it never opens the lightbox.
  await watch.click();
  await expect(v.page).toHaveURL(new RegExp(`/${WATCH_TARGET}$`));
  await expect(v.page.locator("dialog[open]")).toHaveCount(0);
}
