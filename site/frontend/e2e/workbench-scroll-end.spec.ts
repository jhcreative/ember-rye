/**
 * BACKLOG-0449 — every Workbench tab stops scrolling at its last content.
 *
 * John, 2026-10-22, on rockstarblends.com's Blog console (75 posts): he could scroll until the
 * last row and the pager sat in the top half of the frame and the rest was empty grey. "This
 * anti-pattern should never happen." So this is a house rule, walked over every tab, not a Blog
 * test.
 *
 * The measure, per scroll frame (the tab panel, and each Table's own scroller): the distance it
 * can scroll is at most how far its CONTENT reaches past it, plus its own bottom padding, ±1px.
 * Content is every rendered box bigger than 1×1. A visually hidden 1px span is not content, and
 * that is the point: the Blog console's hidden row titles (`position: absolute`) escaped the
 * Table's scroller, resolved against the panel, and stretched it 4,748px past an 882px console
 * (measured at 1440×900, 2026-10-29). A frame whose content fits does not scroll at all (AC-2).
 *
 * The walk is the Workbench's own nav (app/lib/workbench-nav.ts: every section and subtab an admin
 * is offered), every module pillar's console, and one page's editor tabs, so a tab added there is
 * walked here without editing this spec (AC-5). Red first on the v1.1.3 Blog console with 30
 * posts. Hermetic: the posts carry this run's stamp and are deleted after. The Blog console's own
 * end state at two widths (AC-4) is the blog module's spec, blog-console-scroll-end.spec.ts.
 */
import { expect, test } from "@playwright/test";

import {
  AUDIENCE_TABS,
  CONTENT_TABS,
  SITE_TABS,
  WORKBENCH_TABS,
  tabsFor,
} from "../app/lib/workbench-nav";
import { expectStopsAtContent } from "./scroll-end";

const STAMP = Date.now().toString(36).slice(-6);
const SEEDED = 30;
const seeded: string[] = [];

test.beforeAll(async ({ request }) => {
  // Enough posts to fill the Blog console past one frame, where the escape showed. No blog
  // module, no Blog console: the walk below still covers every other tab.
  const blog = await request.get("/api/pages/blog?preview=1");
  if (!blog.ok()) return;
  for (let i = 0; i < SEEDED; i++) {
    const slug = `scroll-end-${STAMP}-${String(i).padStart(2, "0")}`;
    const res = await request.post("/api/pages", {
      data: {
        slug,
        title: `Scroll end ${i}`,
        html: "",
        js: "",
        scss: "",
        nav_area: "header",
        parent_slug: "blog",
        under_module_pillar: true,
      },
    });
    expect(res.ok(), `create ${slug} → ${res.status()}`).toBeTruthy();
    seeded.push(slug);
  }
});

test.afterAll(async ({ request }) => {
  for (const slug of seeded) await request.delete(`/api/pages/blog/${slug}`);
});

test("AC-5: every Workbench section and subtab stops at its last content", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const paths = [
    ...tabsFor("admin", WORKBENCH_TABS),
    ...tabsFor("admin", CONTENT_TABS),
    ...tabsFor("admin", SITE_TABS),
    ...tabsFor("admin", AUDIENCE_TABS),
  ].map((t) => t.to);
  for (const path of paths) {
    await page.goto(path);
    await expectStopsAtContent(page, path);
  }
});

test("AC-5: every module console and a page's editor tabs stop at their last content", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const pages = (await (await request.get("/api/pages")).json()) as {
    slug: string;
    page_mode?: string;
    parent_slug: string | null;
    is_home: boolean;
  }[];
  const modules = pages
    .filter((p) => p.page_mode === "module" && p.parent_slug === null)
    .map((p) => `/workbench/${p.slug}/module`);
  const home = pages.find((p) => p.is_home);
  const editor = home
    ? [
        `/workbench/${home.slug}`,
        `/workbench/${home.slug}/content`,
        `/workbench/${home.slug}/media`,
      ]
    : [];
  expect(modules.length + editor.length, "screens to walk").toBeGreaterThan(0);
  for (const path of [...modules, ...editor]) {
    await page.goto(path);
    await expectStopsAtContent(page, path);
  }
});
