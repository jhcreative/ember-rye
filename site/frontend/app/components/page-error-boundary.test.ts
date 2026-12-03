// BACKLOG-0559 #4 and #5: the 404 page and every other error, rendered (react-dom/server).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, Outlet, RouterProvider, UNSAFE_ErrorResponseImpl } from "react-router";
import { describe, expect, it } from "vitest";

import { PageErrorBoundary } from "./PageErrorBoundary";

const MENU = [
  { slug: "our-story", title: "Our Story", children: [] },
  { slug: "shop", title: "Book a Night", children: [] },
];

function render(error: unknown, notFoundMediaId: string | null = null) {
  const router = createMemoryRouter(
    [
      {
        id: "root",
        path: "/",
        loader: () => null,
        element: createElement(Outlet),
        children: [{ index: true, element: createElement(PageErrorBoundary, { error }) }],
      },
    ],
    {
      initialEntries: ["/"],
      hydrationData: {
        loaderData: { root: { menu: MENU, contact: { not_found_media_id: notFoundMediaId } } },
      },
    },
  );
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

const notFound = new UNSAFE_ErrorResponseImpl(404, "Not Found", null);

describe("the 404 page (BACKLOG-0559)", () => {
  it("#4 unset: a brand band with no picture, the words, the primary action and Home", () => {
    const html = render(notFound);
    expect(html).toContain('class="tlr-error-page tlr-not-found"');
    expect(html).toContain('class="tlr-not-found__band"');
    expect(html).not.toContain("<img");
    expect(html).toContain("<h1>Page not found</h1>");
    expect(html).toMatch(/<a[^>]*class="tlr-not-found__cta"[^>]*href="\/shop"[^>]*>Book a Night<\/a>/);
    expect(html).toMatch(/<a[^>]*class="tlr-not-found__home"[^>]*href="\/"[^>]*>Back to home<\/a>/);
  });

  it("#4 set: the picture sits in the band, from the library, with the same words", () => {
    const html = render(notFound, "3f7c1b52-0000-4000-8000-000000000001");
    expect(html).toMatch(/<img[^>]*class="tlr-not-found__img"[^>]*src="\/api\/media\/3f7c1b52-0000-4000-8000-000000000001/);
    expect(html).toContain("<h1>Page not found</h1>");
  });

  it("#5 other errors keep the plain frame: no band, no picture, no primary action", () => {
    for (const [error, heading] of [
      [new UNSAFE_ErrorResponseImpl(504, "", null), "This page didn’t load"],
      [new UNSAFE_ErrorResponseImpl(500, "", null), "Error 500"],
      [new Error("boom"), "Something went wrong"],
    ] as const) {
      const html = render(error, "3f7c1b52-0000-4000-8000-000000000001");
      expect(html).toContain('<div class="tlr-error-page">');
      expect(html).not.toContain("tlr-not-found");
      expect(html).not.toContain("<img");
      expect(html).toContain(`<h1>${heading}</h1>`);
      expect(html).toContain(">Back to home</a>");
    }
  });
});
