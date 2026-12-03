import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// BACKLOG-0213 — on a phone a Section reads title → (leading subtitle) → image → text.
//
// John, 2026-09-23: "on mobile single column views, make the sequence title/initial subtitle,
// image, then text. the image comes last right now and messes up the association rhythm."
// The DOM stays `h2 figure h3 p…` (desktop's float needs it); only the phone flex `order`
// moves. So this measures PAINT order (each child's top edge), not the markup.
//
// Self-provisioned: one published page, two Sections — one opens with a subheading and has a
// LATER subheading too, one opens straight into a paragraph. Its own slug, so no other spec
// shares it.
const SLUG = "e2e-section-mobile-order";

const text = (t: string) => [{ text: t }];

async function provision(request: APIRequestContext): Promise<void> {
  const list = await request.get("/api/media?limit=1");
  expect(list.ok(), "the fixtures seed one library image").toBeTruthy();
  const body = await list.json();
  const media = (Array.isArray(body) ? body : body.items ?? [])[0];
  expect(media, "a library image to float").toBeTruthy();
  const figure = {
    type: "figure",
    media_id: media.id,
    alt: "A test figure",
    placement: "float-right",
    float_width: 400,
  };

  const blocks = [
    {
      type: "section",
      keep_narrow: false,
      headline: { type: "h2", inlines: text("Lead heading") },
      image: figure,
      content: [
        { type: "h3", inlines: text("Lead subtitle") },
        { type: "p", inlines: text("First paragraph.") },
        { type: "h3", inlines: text("Later subtitle") },
        { type: "p", inlines: text("Second paragraph.") },
      ],
    },
    {
      type: "section",
      keep_narrow: false,
      headline: { type: "h2", inlines: text("Plain heading") },
      image: figure,
      content: [
        { type: "p", inlines: text("Opening paragraph.") },
        { type: "p", inlines: text("Closing paragraph.") },
      ],
    },
  ];

  const existing = await request.get(`/api/pages/${SLUG}?preview=1`);
  if (existing.status() === 404) {
    const created = await request.post("/api/pages", {
      data: { slug: SLUG, title: "Section mobile order", html: "", js: "", scss: "", nav_area: "private" },
    });
    expect(created.ok(), `create ${SLUG}: ${await created.text()}`).toBeTruthy();
  }
  const put = await request.put(`/api/pages/${SLUG}`, {
    data: {
      title: "Section mobile order",
      html: "",
      js: "",
      scss: "",
      status: "published",
      content_mode: "blocks",
      blocks,
    },
  });
  expect(put.ok(), `publish ${SLUG}: ${await put.text()}`).toBeTruthy();
}

/** Each child of the Nth image Section, in PAINT order (top edge), as a short label. */
async function paintOrder(page: Page, n: number): Promise<string[]> {
  return page.locator("section.tlr-section--has-image").nth(n).evaluate((s) =>
    [...s.children]
      .map((c) => ({
        y: c.getBoundingClientRect().top,
        label: c.classList.contains("tlr-section-figure")
          ? "IMAGE"
          : `${c.tagName.toLowerCase()}:${(c.textContent ?? "").trim()}`,
      }))
      .sort((a, b) => a.y - b.y)
      .map((c) => c.label),
  );
}

test("BACKLOG-0213 — on a phone: title, leading subtitle, image, then the text", async ({
  page,
  request,
}) => {
  await provision(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${SLUG}`);

  expect(await paintOrder(page, 0)).toEqual([
    "h2:Lead heading",
    "h3:Lead subtitle",
    "IMAGE",
    "p:First paragraph.",
    "h3:Later subtitle", // a LATER subtitle stays in the body (AC-2)
    "p:Second paragraph.",
  ]);
  expect(await paintOrder(page, 1)).toEqual([
    "h2:Plain heading",
    "IMAGE",
    "p:Opening paragraph.",
    "p:Closing paragraph.",
  ]);
});

test("BACKLOG-0213 AC-4 — at 600px and wider the figure still floats beside the text", async ({
  page,
  request,
}) => {
  await provision(request);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/${SLUG}`);
  const figure = page.locator("section.tlr-section--has-image").first().locator(".tlr-section-figure");
  await expect(figure).toHaveCSS("float", "right");
  await expect(page.locator("section.tlr-section--has-image").first()).not.toHaveCSS("display", "flex");
});
