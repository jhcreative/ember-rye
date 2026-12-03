import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// The footer's two v1.1.8 changes, in one place because Jony reviews them as one set.
//
//   BACKLOG-0515: the fine-print title takes the footer's own text colour. It took the brand
//   heading colour, which on the house palette IS the band's primary: a title at about 1:1
//   against its ground. Proven by axe's colour-contrast rule on the footer, and by the computed
//   colour equalling the band's text colour.
//   BACKLOG-0522: a YouTube link renders the YouTube mark, named by its label, in the author's
//   row order; a third link on one platform is refused.
//
// Hermetic (PQ-7): the fine print and the social links are read first and put back.

test.describe("the footer (0515, 0522)", () => {
  let saved: { footer_text: unknown; social_links: unknown } | null = null;

  test.beforeAll(async ({ request }) => {
    const res = await request.get("/api/site-settings");
    expect(res.ok()).toBeTruthy();
    const s = await res.json();
    saved = { footer_text: s.footer_text ?? null, social_links: s.social_links ?? [] };
    const put = await request.put("/api/site-settings", {
      data: {
        footer_text: { title: "The fine print", columns: [], lines: ["Made by hand. Shipped with care."] },
        social_links: [
          { platform: "instagram", url: "https://instagram.com/e2e-0522", label: "" },
          { platform: "youtube", url: "https://www.youtube.com/@e2e-0522", label: "Our channel" },
        ],
      },
    });
    expect(put.ok(), `settings save failed (${put.status()}): ${await put.text()}`).toBeTruthy();
  });

  test.afterAll(async ({ request }) => {
    if (saved) await request.put("/api/site-settings", { data: saved });
  });

  for (const width of [320, 1440]) {
    test(`0515: the fine-print title reads at AA on the band at ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      const title = page.locator(".tlr-footer-fine-print__title");
      await expect(title).toHaveText("The fine print");
      const colours = await title.evaluate((el) => ({
        title: getComputedStyle(el).color,
        band: getComputedStyle(el.closest(".tlr-site-footer") as Element).color,
      }));
      expect(colours.title, "the title takes the footer's text colour").toBe(colours.band);
      const axe = await new AxeBuilder({ page }).include(".tlr-site-footer").withRules(["color-contrast"]).analyze();
      expect(axe.violations, JSON.stringify(axe.violations.map((v) => v.nodes.map((n) => n.target)))).toEqual([]);
      await page.locator(".tlr-site-footer").screenshot({ path: info.outputPath(`footer-${width}.png`) });
    });
  }

  test("0522: the YouTube link renders its mark, named by its label, in row order", async ({ page }) => {
    await page.goto("/");
    const links = page.locator(".tlr-site-footer a[href^='https://']").filter({ has: page.locator("svg") });
    await expect(links).toHaveCount(2);
    await expect(links.nth(0)).toHaveAttribute("href", "https://instagram.com/e2e-0522");
    const yt = links.nth(1);
    await expect(yt).toHaveAttribute("href", "https://www.youtube.com/@e2e-0522");
    await expect(yt).toHaveAccessibleName("Our channel");
    await expect(yt.locator("svg[aria-hidden='true']")).toHaveCount(1);
  });

  test("0522: a third link on one platform is refused at the edge", async ({ request }) => {
    const res = await request.put("/api/site-settings", {
      data: {
        social_links: ["a", "b", "c"].map((n) => ({
          platform: "youtube",
          url: `https://www.youtube.com/@${n}`,
          label: n,
        })),
      },
    });
    expect(res.status()).toBe(422);
  });
});
