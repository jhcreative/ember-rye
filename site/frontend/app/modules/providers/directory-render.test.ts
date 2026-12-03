// The directory's render, held without a browser (react-dom/server in node).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { OptionRow } from "./ProviderSearch";
import { CountBadge } from "./ProviderSkeleton";

const row = (options: { value: string; label: string }[]) =>
  renderToStaticMarkup(
    createElement(OptionRow, {
      label: "Filter by location",
      allLabel: "All Locations",
      options,
      selected: [],
      onToggle: () => {},
      onClear: () => {},
    }),
  );

describe("BACKLOG-0563 #3: a facet with fewer than two values shows no row", () => {
  it("no values and one value draw nothing (Ember & Rye: everyone in Michigan)", () => {
    expect(row([])).toBe("");
    expect(row([{ value: "MI", label: "Michigan" }])).toBe("");
  });
  it("two values draw the row, its choices and the way back", () => {
    const html = row([
      { value: "MI", label: "Michigan" },
      { value: "OH", label: "Ohio" },
    ]);
    expect(html).toContain('role="group"');
    expect(html).toContain(">Michigan<");
    expect(html).toContain(">Ohio<");
    expect(html).toContain(">All Locations<");
  });
});

describe("BACKLOG-0553 PE1: the count badge reads as a separate word", () => {
  it("carries a hidden \", \" before the number, so the h1 reads \"The People, 9\"", () => {
    const html = renderToStaticMarkup(createElement(CountBadge, { count: 9 }));
    expect(html.replace(/<[^>]+>/g, "")).toBe(", 9");
    // The comma is in its own span (the visually hidden one); the number is the pill's own text.
    expect(html).toMatch(/<span[^>]*><span[^>]*>, <\/span>9<\/span>/);
  });
});
