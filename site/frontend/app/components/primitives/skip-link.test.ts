// BACKLOG-0415 — the skip link. Rendered through renderToStaticMarkup, as the other markup tests
// in this tree are; the layout half reads root.tsx's source, because the App layout needs a
// router and loaders to render and the facts at stake are two attributes and an order.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MAIN_ID, SkipLink } from "./SkipLink";

const ROOT = readFileSync(fileURLToPath(new URL("../../root.tsx", import.meta.url)), "utf8");

describe("SkipLink (BACKLOG-0415)", () => {
  it("is a plain anchor to the layout's main, so it works with JS off", () => {
    expect(renderToStaticMarkup(createElement(SkipLink))).toBe(
      '<a class="tlr-skip-link" href="#tlr-main">Skip to content</a>',
    );
    expect(MAIN_ID).toBe("tlr-main");
  });

  it("renders before the header, on public paths only (AC-1, AC-4)", () => {
    const link = ROOT.indexOf("{!isGatedPath(pathname) ? <SkipLink /> : null}");
    const header = ROOT.indexOf('className="tlr-site-header"');
    expect(link).toBeGreaterThan(-1);
    expect(header).toBeGreaterThan(link);
  });

  it("targets a main that can take focus (AC-2)", () => {
    expect(ROOT).toMatch(/<main id=\{MAIN_ID\} tabIndex=\{-1\}/);
    // one layout <main> carries the id; the error page's <main> renders no header nav to skip
    expect(ROOT.match(/id=\{MAIN_ID\}/g)).toHaveLength(1);
  });
});
