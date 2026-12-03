import { expect, test } from "@playwright/test";

import { expectOk } from "./expect-response";

// BACKLOG-0191 — a social channel can carry more than one profile: two Instagram links with
// their own names render as two footer icons with two distinct accessible names (and titles),
// in author order; the same URL twice is refused; two on one platform without names is refused.

const LINKS = [
  { platform: "instagram", url: "https://instagram.com/e2e-brand", label: "@e2e-brand" },
  { platform: "instagram", url: "https://instagram.com/e2e-founder", label: "The founder on Instagram" },
  { platform: "facebook", url: "https://facebook.com/e2e-brand" },
];

test.afterAll(async ({ request }) => {
  await request.put("/api/site-settings", { data: { social_links: [] } });
});

test("two profiles on one platform render as two icons with two names; the refusals hold", async ({ page, request }) => {
  await expectOk(await request.put("/api/site-settings", { data: { social_links: LINKS } }), "could not write the links");
  await page.goto("/");
  const icons = page.locator(".tlr-footer-social a");
  await expect(icons).toHaveCount(3);
  await expect(icons.nth(0)).toHaveAttribute("aria-label", "@e2e-brand");
  await expect(icons.nth(0)).toHaveAttribute("title", "@e2e-brand");
  await expect(icons.nth(1)).toHaveAttribute("aria-label", "The founder on Instagram");
  await expect(icons.nth(2)).toHaveAttribute("aria-label", "Facebook");
  expect(await icons.nth(2).getAttribute("title")).toBeNull();

  const dup = await request.put("/api/site-settings", {
    data: { social_links: [LINKS[0], { ...LINKS[0], label: "again" }] },
  });
  expect(dup.status()).toBe(422);
  const unnamed = await request.put("/api/site-settings", {
    data: { social_links: [LINKS[0], { platform: "instagram", url: "https://instagram.com/e2e-other" }] },
  });
  expect(unnamed.status()).toBe(422);
});
