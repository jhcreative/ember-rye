/**
 * Site Documents (BACKLOG-0155, v0.9.95) — a PDF with a home that survives a rebuild.
 *
 * The workbench's Documents tab end to end, plus the public download's safety headers:
 *
 *   1. upload a small valid PDF → it lists, with its address;
 *   2. GET that address → 200, `Content-Disposition: attachment`, `nosniff`, a sandboxing
 *      CSP, and byte-identical content (a PDF can carry script, so it must never render
 *      inside the site's origin);
 *   3. a non-PDF → 415, and the refusal is SHOWN in the tab, not swallowed;
 *   4. delete while a page links it → 409, the message says it is in use and the linking
 *      page is named; unlink → delete succeeds, and the address is gone (404).
 *
 * Hermetic: the document name and the linking page are this spec's own, cleared at start.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";

const DOC = "e2e-speaker-kit";
const URL_PATH = `/api/documents/${DOC}.pdf`;
const LINKER = "e2e-docs-linker";

// A minimal, well-formed PDF (one empty page). The server checks the %PDF- signature.
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 72]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  "latin1",
);

async function clean(request: APIRequestContext) {
  await request.put(`/api/pages/${LINKER}`, {
    data: { title: "E2E Docs Linker", html: "", js: "", scss: "", content_mode: "code" },
  });
  const list = await request.get("/api/documents");
  if (list.ok()) {
    for (const d of (await list.json()) as { id: string; name: string }[]) {
      if (d.name === DOC) await request.delete(`/api/documents/${d.id}`);
    }
  }
}

async function linkerPage(request: APIRequestContext, html: string) {
  const found = await request.get(`/api/pages/${LINKER}?preview=1`);
  if (!found.ok()) {
    const created = await request.post("/api/pages", {
      data: { slug: LINKER, title: "E2E Docs Linker", html: "", js: "", scss: "", nav_area: "private", content_mode: "code" },
    });
    expect(created.status(), await created.text()).toBe(201);
  }
  const put = await request.put(`/api/pages/${LINKER}`, {
    data: { title: "E2E Docs Linker", html, js: "", scss: "", content_mode: "code" },
  });
  expect(put.status(), await put.text()).toBe(200);
}

test.describe("site documents", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(90000);
    await clean(page.request);
  });

  test("upload, safe public download, a refused non-PDF, and delete guarded by its links", async ({ page }) => {
    // Content → Documents (ADR-0105): a Table like its siblings; "+Document" opens the form.
    await page.goto("/workbench/content/documents");
    await expect(page.getByRole("table")).toBeVisible();

    // 1 — upload.
    await page.getByRole("button", { name: "+Document" }).click();
    await expect(page.getByRole("dialog", { name: "New document" })).toBeVisible();
    await page.getByRole("textbox", { name: /address name/i }).fill(DOC);
    await page.getByRole("textbox", { name: /^title/i }).fill("E2E Speaker Kit");
    const up = page.waitForResponse((r) => r.url().endsWith("/api/documents") && r.request().method() === "POST");
    await page.locator('input[type="file"][accept*="pdf"]').setInputFiles({ name: "kit.pdf", mimeType: "application/pdf", buffer: PDF });
    expect((await up).status()).toBe(201);
    // Success closes the panel; the confirmation reads above the list it changed.
    await expect(page.getByRole("dialog", { name: "New document" })).toBeHidden();
    await expect(page.getByRole("status")).toContainText(`Uploaded — ${URL_PATH}`);
    await expect(page.locator("code", { hasText: URL_PATH })).toBeVisible();

    // 2 — the public download: headers + identical bytes.
    const dl = await page.request.get(URL_PATH);
    expect(dl.status()).toBe(200);
    const h = dl.headers();
    expect(h["content-disposition"] ?? "").toMatch(/^attachment/i);
    expect((h["x-content-type-options"] ?? "").toLowerCase()).toBe("nosniff");
    expect(h["content-security-policy"] ?? "").toMatch(/sandbox/);
    expect(Buffer.compare(await dl.body(), PDF)).toBe(0);

    // 3 — a non-PDF is refused, and the refusal is shown beside the form that caused it.
    await page.getByRole("button", { name: "+Document" }).click();
    await page.getByRole("textbox", { name: /address name/i }).fill("e2e-not-a-pdf");
    const refused = page.waitForResponse((r) => r.url().endsWith("/api/documents") && r.request().method() === "POST");
    await page
      .locator('input[type="file"][accept*="pdf"]')
      .setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("just some text, not a PDF\n") });
    expect((await refused).status()).toBe(415);
    await expect(page.getByRole("status")).not.toContainText("Uploaded");
    await expect(page.getByRole("status")).not.toBeEmpty();
    await expect(page.locator("code", { hasText: "/api/documents/e2e-not-a-pdf.pdf" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // 4 — delete is refused while a page links it.
    await linkerPage(page.request, `<p><a href="${URL_PATH}">Speaker kit</a></p>`);
    await page.reload();
    const del1 = page.waitForResponse((r) => r.url().includes("/api/documents/") && r.request().method() === "DELETE");
    await page.getByRole("button", { name: "Delete E2E Speaker Kit" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    expect((await del1).status()).toBe(409);
    await expect(page.getByRole("link", { name: /E2E Docs Linker/ })).toBeVisible();
    await expect(page.locator("code", { hasText: URL_PATH })).toBeVisible();
    expect((await page.request.get(URL_PATH)).status()).toBe(200);

    // …and succeeds once the link is gone; the address then 404s.
    await linkerPage(page.request, "<p>No kit here.</p>");
    const del2 = page.waitForResponse((r) => r.url().includes("/api/documents/") && r.request().method() === "DELETE");
    await page.getByRole("button", { name: "Delete E2E Speaker Kit" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    expect((await del2).status()).toBe(204);
    await expect(page.getByRole("status")).toContainText(`Deleted ${URL_PATH}.`);
    await expect(page.locator("code", { hasText: URL_PATH })).toHaveCount(0);
    expect((await page.request.get(URL_PATH)).status()).toBe(404);
  });
});
