import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";

import { SiteNav } from "./SiteNav";

// BACKLOG-0488: the entry whose URL IS the current one has no href and stays announced as current.
const menu = [
  { slug: "about", title: "About", children: [] },
  { slug: "work", title: "Work", children: [{ slug: "one", title: "One", children: [] }] },
];

function renderAt(path: string) {
  const router = createMemoryRouter(
    [{ path: "*", element: createElement(SiteNav, { menu } as never) }],
    { initialEntries: [path] },
  );
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

describe("SiteNav's current page", () => {
  it("drops the href on a childless page, in the menu and the panel", () => {
    const html = renderAt("/about");
    expect(html).not.toContain('href="/about"');
    expect(html.match(/<a[^>]*aria-current="page"[^>]*>About/g)).toHaveLength(2);
  });

  it("treats a trailing slash as the same page", () => {
    expect(renderAt("/about/")).not.toContain('href="/about"');
  });

  it("keeps a pillar with children focusable, without a href", () => {
    const html = renderAt("/work");
    expect(html).not.toContain('href="/work"');
    expect(html).toMatch(/<a[^>]*class="tlr-menu-pillar"[^>]*tabindex="0"/);
    expect(html).not.toMatch(/<a[^>]*aria-disabled="true"[^>]*class="tlr-menu-pillar"/);
    expect(html).toContain('href="/work/one"');
  });

  it("leaves the pillar a live link on its child page", () => {
    const html = renderAt("/work/one");
    expect(html).toContain('href="/work"');
    expect(html).not.toContain('href="/work/one"');
  });

  it("keeps the entry live when the query string differs (done-when 6)", () => {
    expect(renderAt("/about?utm_source=x")).toContain('href="/about"');
  });

  it("marks the entry for nav-enhance, which restores it for a fragment", () => {
    expect(renderAt("/about")).toContain('data-nav-current="/about"');
  });

  it("drops Home's href on the home page only", () => {
    expect(renderAt("/")).not.toMatch(/href="\/"[^>]*>\s*Home/);
    expect(renderAt("/about")).toMatch(/href="\/"[^>]*>\s*Home/);
  });
});
