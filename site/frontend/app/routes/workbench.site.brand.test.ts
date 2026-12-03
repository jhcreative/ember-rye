// PR #240 C-5 — the Title suffix field stops at the backend's cap while you type.
//
// The backend refuses a suffix over 60 characters (schemas/site_settings.py TITLE_SUFFIX_MAX,
// measured after the trim) with a 422. Without a live limit that refusal arrives only after
// the autosave, as an error on a field the author has already left. The backend stays the
// authority; this only moves the honest answer to the moment of typing.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

const field = (name: string) => ({
  id: `f-${name}`,
  name,
  value: "",
  onChange: () => {},
  onBlur: () => {},
});

vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  useOutletContext: () => ({
    form: {
      field,
      values: { site_title: "Rockstar", site_subtitle: "Topical Botanical Blends" },
    },
    settings: null,
    onSubmit: () => {},
    openIconPanel: () => {},
  }),
}));

const { default: EditorSiteBrand } = await import("./workbench.site.brand");
// BACKLOG-0511 — Brand's footer image picks through the ImagePicker the Site layout hosts.
const { ImagePickerProvider } = await import("../components/primitives");
const picker = (child: ReturnType<typeof createElement>) =>
  createElement(ImagePickerProvider, {
    allImages: [],
    upload: { action: "/media-upload", pageId: "", onUploaded: () => {} },
    children: child,
  });

describe("Workbench → Site → Brand: Title suffix", () => {
  const html = renderToStaticMarkup(
    createElement(MemoryRouter, null, picker(createElement(EditorSiteBrand))),
  );
  const input = html.match(/<input[^>]*name="title_suffix"[^>]*>/)?.[0] ?? "";

  it("renders under Site subtitle with the name titles end with today as its placeholder", () => {
    expect(input).toContain('placeholder="Rockstar Topical Botanical Blends"');
    expect(html.indexOf('name="site_subtitle"')).toBeLessThan(html.indexOf('name="title_suffix"'));
  });

  it("carries maxLength 60, the backend's cap", () => {
    expect(input).toContain('maxLength="60"');
  });
});

describe("Workbench → Site → Brand: Footer image (BACKLOG-0511)", () => {
  const html = renderToStaticMarkup(
    createElement(MemoryRouter, null, picker(createElement(EditorSiteBrand))),
  );
  it("is a named group with the one Add action when no image is set, and says what it does", () => {
    expect(html).toMatch(/role="group" aria-labelledby="tlr-footer-image-label"/);
    expect(html).toContain("Add footer image");
    expect(html).toContain("under a dark overlay");
  });
});
