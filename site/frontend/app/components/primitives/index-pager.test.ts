// BACKLOG-0448 AC-2/AC-4 — the one public index pager: nothing at one page (no "Page 1 of 1"),
// real links and the counter at two or more, each module's own words.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";

import { IndexPager, type IndexPagerProps } from "./IndexPager";

const shop: Omit<IndexPagerProps, "currentPage" | "pageCount"> = {
  label: "Shop pages",
  hrefFor: (n) => (n > 1 ? `/shop?page=${n}` : "/shop"),
  prev: "← Previous",
  next: "Next →",
  prevLabel: "Previous products",
  nextLabel: "Next products",
};

function render(currentPage: number, pageCount: number): string {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: createElement(IndexPager, { ...shop, currentPage, pageCount }),
      },
    ],
    { initialEntries: ["/shop"] },
  );
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

describe("IndexPager (BACKLOG-0448)", () => {
  it("draws nothing at one page or none: twenty or fewer items have no pager", () => {
    expect(render(1, 1)).toBe("");
    expect(render(1, 0)).toBe("");
  });

  it("at two pages: the counter, a Next link to page 2, and no Previous on page 1", () => {
    const html = render(1, 2);
    expect(html).toContain('aria-label="Shop pages"');
    expect(html).toMatch(/Page <!-- -->1<!-- --> of <!-- -->2|Page 1 of 2/);
    expect(html).toContain('href="/shop?page=2"');
    expect(html).toContain("Next →");
    expect(html).not.toContain("Previous products");
  });

  it("on the last page: Previous back, no Next", () => {
    const html = render(2, 2);
    expect(html).toContain('href="/shop"');
    expect(html).toContain("← Previous");
    expect(html).not.toContain("Next products");
  });
});
