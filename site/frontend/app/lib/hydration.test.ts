import { describe, expect, it } from "vitest";

import { documentHydrates, PRIMITIVE_MARKER } from "./hydration";

// ADR-0093 / PERF-04 step 3 — the pure half of "a public page ships zero React unless it
// places a primitive". The rendered half (no <script type="module">, no
// __reactRouterContext, no stream) is proven against a built instance, because a predicate
// can be right while the component that calls it is wrong.

const root = { id: "root", data: { siteName: "x" } };
const brochure = (html: string, extra: Record<string, unknown> = {}) => [
  root,
  { id: "routes/page", data: { html, moduleKey: null, ...extra } },
];

describe("documentHydrates", () => {
  it("a brochure page with no primitive does not hydrate", () => {
    expect(documentHydrates(brochure("<p>Hello</p>"))).toBe(false);
  });

  it("the home page and a child page are brochure pages too", () => {
    for (const id of ["routes/home", "routes/page.child"]) {
      expect(
        documentHydrates([root, { id, data: { html: "<p>x</p>", moduleKey: null } }]),
        id,
      ).toBe(false);
    }
  });

  it("a tag hub is links and nothing else — no hydration", () => {
    expect(
      documentHydrates([root, { id: "routes/tag.$slug", data: { tag: "a", pages: [] } }]),
    ).toBe(false);
  });

  it("a page that places a primitive does NOT hydrate — its side panels are plain DOM (BACKLOG-0214)", () => {
    // rockstarblends.com's home: ten feed-card side panels used to pull in React (113 KB) ahead of
    // the LCP image. side-panel-enhance builds them as native <dialog>s on a brochure document.
    expect(PRIMITIVE_MARKER).toBe("data-tlr-primitive");
    expect(
      documentHydrates(
        brochure(`<div ${PRIMITIVE_MARKER}="side-panel" data-tlr-id="sizing">Sizes</div>`),
      ),
    ).toBe(false);
  });

  it("a page carrying an installed module's island marker hydrates; the marker is the module's own", () => {
    const html = '<button data-tlr-provider-panel="x">Info</button>';
    expect(documentHydrates(brochure(html))).toBe(false);
    expect(documentHydrates(brochure(html), ["data-tlr-provider-panel"])).toBe(true);
    expect(documentHydrates(brochure("<p>plain</p>"), ["data-tlr-provider-panel"])).toBe(false);
  });

  it("a module-mode page hydrates — its surface is a React component with client state", () => {
    expect(documentHydrates(brochure("", { moduleKey: "blog" }))).toBe(true);
  });

  it("every tool route hydrates, including ones this file has never heard of", () => {
    for (const id of [
      "routes/login",
      "routes/forgot-password",
      "routes/reset-password",
      "routes/workbench",
      "routes/workbench.$slug",
      "routes/ops",
      "routes/some-future-app",
    ]) {
      expect(documentHydrates([root, { id, data: {} }]), id).toBe(true);
    }
  });

  it("an error render on a public slug (no data) is static", () => {
    expect(documentHydrates([root, { id: "routes/page", data: undefined }])).toBe(false);
  });

  it("no matches at all fails toward hydrating", () => {
    expect(documentHydrates([])).toBe(true);
  });
});
