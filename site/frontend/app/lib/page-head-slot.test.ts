import { describe, expect, it } from "vitest";

import {
  carriesPageHeadSlot,
  PAGE_HEAD_SLOT,
  pageHeadHtml,
  placePageHead,
} from "./page-head-slot";

const HEAD = { sectionLabel: "Portfolio", title: "A <Ring>", subtitle: null };

describe("the page head slot (BACKLOG-0505)", () => {
  it("draws core's head in the slot: eyebrow, one h1, escaped, in a header", () => {
    const out = placePageHead(
      `<article>${PAGE_HEAD_SLOT}<p>x</p></article>`,
      HEAD,
    );
    expect(out).toBe(
      '<article><header class="tlr-page-head"><p class="tlr-page-eyebrow">Portfolio</p><h1 class="tlr-page-title-display">A &lt;Ring&gt;</h1></header><p>x</p></article>',
    );
  });
  it("a body without the slot comes back unchanged, and says so", () => {
    expect(placePageHead("<p>x</p>", HEAD)).toBe("<p>x</p>");
    expect(carriesPageHeadSlot("<p>x</p>")).toBe(false);
    expect(carriesPageHeadSlot(`a${PAGE_HEAD_SLOT}`)).toBe(true);
    expect(carriesPageHeadSlot(null)).toBe(false);
  });
  it("never two h1s: only the first slot takes the head, a second is dropped", () => {
    const out = placePageHead(
      `${PAGE_HEAD_SLOT}<p>x</p>${PAGE_HEAD_SLOT}`,
      HEAD,
    );
    expect(out.match(/<h1/g)).toHaveLength(1);
    expect(out).not.toContain(PAGE_HEAD_SLOT);
  });
  it("an absent eyebrow or subtitle is simply absent; a subtitle follows the title", () => {
    expect(
      pageHeadHtml({ sectionLabel: null, title: "T", subtitle: "S" }),
    ).toBe(
      '<header class="tlr-page-head"><h1 class="tlr-page-title-display">T</h1><h2 class="tlr-page-subtitle">S</h2></header>',
    );
  });
});
