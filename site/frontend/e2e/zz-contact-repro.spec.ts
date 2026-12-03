import { test, expect } from "@playwright/test";
test("repro: Site › Contact phone change saves and reaches the footer", async ({ page }) => {
  const puts: { status: number; body: string }[] = [];
  page.on("response", async (r) => {
    if (r.request().method() === "PUT" && r.url().includes("/workbench/site")) {
      puts.push({ status: r.status(), body: (await r.text()).slice(0, 300) });
    }
  });
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("/workbench/site/contact");
  const phone = page.getByLabel("Phone");
  await expect(phone).toBeVisible();
  const stamp = `555-01${Date.now().toString().slice(-2)}`;
  await phone.fill(stamp);
  await page.waitForTimeout(2500);
  console.log("PUTS", JSON.stringify(puts));
  console.log("ERRORS", JSON.stringify(errors));
  // what does the API hold now?
  const api = await page.request.get("/api/site-settings");
  const body = await api.json();
  console.log("API contact_phone =", body.contact_phone);
  await page.reload();
  console.log("FIELD after reload =", await page.getByLabel("Phone").inputValue());
  const pub = await page.request.get("/");
  const html = await pub.text();
  console.log("FOOTER has stamp?", html.includes(stamp));
  const idx = html.indexOf("tlr-footer");
  console.log("FOOTER snippet:", html.slice(idx, idx + 600).replace(/\s+/g, " "));
});
