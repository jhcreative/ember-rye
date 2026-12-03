import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { expectOk } from "./expect-response";

/**
 * BACKLOG-0507: the chrome line's height (`--tlr-bar-h`), the mark docked in it (`--tlr-bar-mark`)
 * and the button corner (`--tlr-button-radius`) are theme tokens.
 *
 * Two halves, measured the same way:
 *   1. DEFAULTS: every number is the literal it replaced (50px header and band, the identity docked
 *      at 25px, a 32px mark, each button's own corner), so no live site moves.
 *   2. OVERRIDDEN as HRH runs it (a 64px bar, a 29px mark) plus a squarer button: the header, the
 *      hero band, the docked identity and the nav follow the ONE token, and the first block under
 *      the docked band keeps the same air it has at 50px. Before the tokens existed the override
 *      changed nothing, and the header still measured 50px.
 */

const HERO = "e2e-bar-hero";
const TEXT_HERO = "e2e-bar-text-hero";
const PLAIN = "e2e-bar-plain";
const OVERRIDE =
  ":root { --tlr-bar-h: 64px; --tlr-bar-mark: 29px; --tlr-button-radius: 6px; }";

const sections = (n: number, withCta = false) =>
  Array.from({ length: n }, (_, i) => ({
    type: "section",
    headline: { type: "h2", inlines: [{ text: `Section ${i + 1}` }] },
    content: [
      {
        type: "p",
        inlines: [{ text: "Body copy under the band, tall enough to scroll." }],
      },
      ...(withCta && i === 0
        ? [{ type: "cta", label: "Book a visit", href: "/visit" }]
        : []),
    ],
  }));

async function putPage(
  request: APIRequestContext,
  slug: string,
  title: string,
  extra: Record<string, unknown>,
) {
  const body = {
    title,
    html: "",
    js: "",
    scss: "",
    content_mode: "blocks",
    nav_area: "private",
    status: "published",
    ...extra,
  };
  const existing = await request.get(`/api/pages/${slug}?preview=1`);
  if (!existing.ok()) {
    const created = await request.post("/api/pages", {
      data: { slug, ...body },
    });
    expect(
      created.ok(),
      `create ${slug}: ${created.status()} ${await created.text()}`,
    ).toBe(true);
  }
  const res = await request.put(`/api/pages/${slug}`, { data: body });
  expect(
    res.ok(),
    `provision ${slug}: ${res.status()} ${await res.text()}`,
  ).toBe(true);
  await expectOk(await request.get(`/api/pages/${slug}`), `${slug} not public`);
}

test.beforeAll(async ({ playwright, baseURL }) => {
  const request = await playwright.request.newContext({
    baseURL,
    storageState: "e2e/.auth/admin.json",
  });
  const media = await request.get("/api/media?limit=1");
  await expectOk(media, "media library unreadable");
  const mediaBody = await media.json();
  const items = Array.isArray(mediaBody) ? mediaBody : (mediaBody.items ?? []);
  expect(items.length, "no library image to build a hero from").toBeGreaterThan(
    0,
  );
  await putPage(request, HERO, "Bar Hero", {
    hero_layout: "image_hero",
    hero_media_id: items[0].id,
    blocks: sections(20),
  });
  await putPage(request, TEXT_HERO, "Bar Text Hero", {
    hero_layout: "text_hero",
    hero_media_id: items[0].id,
    hero_text: {
      eyebrow: "From the bench",
      headline: "One line, one band.",
      body: "A paragraph.",
      cta: { type: "cta", label: "See the work", href: "/work" },
      code: { type: "code", html: "", js: "", scss: "" },
    },
    blocks: sections(20),
  });
  await putPage(request, PLAIN, "Bar Plain", {
    blocks: [
      ...sections(3, true),
      { type: "signup", title: "Join the list", submit_label: "Join" },
    ],
  });
  await request.dispose();
});

const px = (v: string) => Math.round(parseFloat(v) * 100) / 100;

/** Scroll past the settle and wait for the dock, then read the band and what sits in it. */
async function docked(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.querySelector<HTMLElement>(".tlr-hero")?.dataset.heroInput,
      ),
    )
    .not.toBeUndefined();
  const distance = await page.evaluate(
    () =>
      document.querySelector(".tlr-hero__spacer")!.getBoundingClientRect()
        .height,
  );
  await page.evaluate((y) => window.scrollTo(0, y), Math.ceil(distance) + 20);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Number(
          getComputedStyle(
            document.querySelector(".tlr-hero")!,
          ).getPropertyValue("--hero-p"),
        ),
      ),
    )
    .toBe(1);
  // Back to exactly the content top, so the first block's air under the band is measurable.
  await page.evaluate((y) => window.scrollTo(0, y), Math.ceil(distance));
  // The condition itself, not a sleep (v1.1.6 backend review m-6): the scroll has landed.
  await expect
    .poll(() => page.evaluate(() => Math.round(window.scrollY)))
    .toBe(Math.ceil(distance));
  return page.evaluate(() => {
    const box = (sel: string) =>
      document.querySelector(sel)?.getBoundingClientRect() ?? null;
    const band = box(".tlr-hero__band")!;
    const identity = box(".tlr-hero__identity")!;
    const mark = box(".tlr-hero__logo, .tlr-hero__dot")!;
    const list = box(".tlr-hero .tlr-menu-list");
    const first = document
      .querySelector(".tlr-hero-content > *")!
      .getBoundingClientRect();
    return {
      band: band.height,
      identityCentre: identity.top + identity.height / 2,
      mark: [mark.width, mark.height],
      nav: list && list.height > 0 ? list.height : null,
      // Measured from the content box's own top, where the docked band's top sits once the
      // settle lands, so a sub-pixel scroll position cannot move it.
      air:
        Math.round(
          (first.top -
            document.querySelector(".tlr-hero-content")!.getBoundingClientRect()
              .top -
            band.height) *
            100,
        ) / 100,
    };
  });
}

async function plainChrome(page: Page) {
  await page.goto(`/${PLAIN}`);
  return page.evaluate(() => {
    const style = (sel: string) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el) : null;
    };
    return {
      header: document
        .querySelector(".tlr-site-header")!
        .getBoundingClientRect().height,
      cta: style(".tlr-cta-button")?.borderTopLeftRadius ?? null,
      signup: style(".tlr-signup-submit")?.borderTopLeftRadius ?? null,
      scrollPad: getComputedStyle(document.documentElement).scrollPaddingTop,
    };
  });
}

async function heroCta(page: Page) {
  await page.goto(`/${TEXT_HERO}`);
  return page.evaluate(() => {
    const el = document.querySelector(".tlr-hero__cta");
    return el ? getComputedStyle(el).borderTopLeftRadius : null;
  });
}

test.describe("the chrome line and the button corner are tokens (BACKLOG-0507)", () => {
  test("defaults: every number is the literal it replaced", async ({
    page,
  }) => {
    const chrome = await plainChrome(page);
    expect(px(String(chrome.header)), "no-hero header").toBe(50);
    expect(chrome.scrollPad, "anchor arrivals clear the band").toBe("58px");
    expect(chrome.cta, "CTA keeps the taste's md corner").toBe("8px");
    if (chrome.signup !== null)
      expect(chrome.signup, "signup keeps the control corner").toBe("4px");
    expect(await heroCta(page), "hero CTA").toBe("4px");

    await page.goto(`/${HERO}`);
    const dock = await docked(page);
    expect(px(String(dock.band)), "hero band").toBe(50);
    expect(
      px(String(dock.identityCentre)),
      "identity docked at the band centre",
    ).toBe(25);
    expect(
      dock.mark.map((v) => px(String(v))),
      "docked mark",
    ).toEqual([32, 32]);
    if (dock.nav !== null) expect(px(String(dock.nav)), "nav band").toBe(50);
  });

  test("overridden (HRH's 64px bar, a 29px mark, a 6px corner): the chrome follows one token", async ({
    page,
  }) => {
    await page.goto(`/${PLAIN}`);
    await page.addStyleTag({ content: OVERRIDE });
    const header = await page.evaluate(
      () =>
        document.querySelector(".tlr-site-header")!.getBoundingClientRect()
          .height,
    );
    expect(px(String(header)), "no-hero header follows --tlr-bar-h").toBe(64);
    const plain = await page.evaluate(() => ({
      cta: getComputedStyle(document.querySelector(".tlr-cta-button")!)
        .borderTopLeftRadius,
      signup: document.querySelector(".tlr-signup-submit")
        ? getComputedStyle(document.querySelector(".tlr-signup-submit")!)
            .borderTopLeftRadius
        : null,
      scrollPad: getComputedStyle(document.documentElement).scrollPaddingTop,
    }));
    expect(plain.scrollPad).toBe("72px");
    expect(plain.cta).toBe("6px");
    if (plain.signup !== null) expect(plain.signup).toBe("6px");

    await page.goto(`/${TEXT_HERO}`);
    await page.addStyleTag({ content: OVERRIDE });
    expect(
      await page.evaluate(
        () =>
          getComputedStyle(document.querySelector(".tlr-hero__cta")!)
            .borderTopLeftRadius,
      ),
    ).toBe("6px");

    await page.goto(`/${HERO}`);
    const base = await docked(page);
    await page.goto(`/${HERO}`);
    await page.addStyleTag({ content: OVERRIDE });
    const dock = await docked(page);
    expect(px(String(dock.band)), "hero band").toBe(64);
    expect(
      px(String(dock.identityCentre)),
      "identity docked at the taller band's centre",
    ).toBe(32);
    expect(
      dock.mark.map((v) => px(String(v))),
      "docked mark",
    ).toEqual([29, 29]);
    if (dock.nav !== null) expect(px(String(dock.nav)), "nav band").toBe(64);
    // The same air as at 50px: the content clears the token, not a literal.
    expect(dock.air, "first block's air under the docked band").toBe(base.air);
  });
});
