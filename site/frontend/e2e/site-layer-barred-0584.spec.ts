/**
 * BACKLOG-0584: the site's authored layer (its CSS and its JS) renders on none of the barred surfaces.
 *
 * ADR-0076 kept the layer off /workbench and /login; 0575 barred page scripts from a wider set. The two lists are one
 * now, so the password pages (a reset token sits in the address) and /ops* lose the layer too. Measured on an instance
 * built WITH a site layer (the Tier 3 recipe in docs/runbooks/local-gate.md: SITE_CSS and SITE_JS), signed in (so /ops
 * renders rather than sending the visitor to /login):
 * no `data-tlr-alteration` element, the layer's bytes absent from the HTML, and no reload (0575's fallback reloads a
 * document reached by client navigation; a document loaded on a barred path must not reload on arrival).
 */
import { expect, test, type APIRequestContext } from "@playwright/test";

async function siteLayer(
  request: APIRequestContext,
): Promise<{ css: string; js: string }> {
  const res = await request.get("/api/alterations/site-layer");
  expect(res.status(), `site layer read: ${await res.text()}`).toBe(200);
  return res.json();
}

test.describe("BACKLOG-0584: no site layer on the password pages or /ops", () => {
  test("the instance carries a site layer, and it runs on a public page", async ({
    page,
    request,
  }) => {
    const layer = await siteLayer(request);
    expect(
      layer.js,
      "this instance carries no site JS layer: stand one up with SITE_JS=... spinup.sh",
    ).toBeTruthy();
    // The control for the HTML checks below: a public document carries the layer's whole source.
    expect(await (await request.get("/")).text()).toContain(layer.js.trim());
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute(
      "data-tlr-alt-js",
      "ran",
    );
  });

  for (const path of [
    "/reset-password",
    "/forgot-password",
    "/Reset-Password",
    "/ops",
    "/ops/design",
  ]) {
    test(`${path} carries neither half of the layer, and does not reload`, async ({
      page,
      request,
    }) => {
      const layer = await siteLayer(request);
      const html = await (await request.get(path)).text();
      // The layer's whole source: a prefix would match the theme's own inline scripts.
      expect(layer.js.trim().length).toBeGreaterThan(30);
      expect(html, `${path} received the site JS`).not.toContain(
        layer.js.trim(),
      );
      expect(html, `${path} received the site CSS`).not.toContain(
        "--tlr-alt-probe",
      );
      expect(html).not.toContain('data-tlr-alteration="js"');

      await page.goto(path);
      await page.waitForLoadState("load");
      expect(
        new URL(page.url()).pathname.toLowerCase(),
        "the barred page itself, not a redirect",
      ).toBe(path.toLowerCase());
      await page.evaluate(() => {
        (window as unknown as { __e2e0584?: string }).__e2e0584 = "same";
      });
      await expect(
        page.locator('script[data-tlr-alteration="js"]'),
      ).toHaveCount(0);
      await expect(page.locator("[data-tlr-alteration]")).toHaveCount(0);
      await expect(page.locator("html")).not.toHaveAttribute(
        "data-tlr-alt-js",
        "ran",
      );
      // No reload: the same window a beat later.
      await page.waitForTimeout(800);
      expect(
        await page.evaluate(
          () => (window as unknown as { __e2e0584?: string }).__e2e0584,
        ),
      ).toBe("same");
    });
  }
});
