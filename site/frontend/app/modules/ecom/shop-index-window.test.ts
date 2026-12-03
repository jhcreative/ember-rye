// BACKLOG-0448 — the storefront's window: page addresses, the current page, and the head links.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { shopCurrentPage, shopIndexHead, shopPageHref } from "./ecom-index";

describe("the storefront window (BACKLOG-0448)", () => {
  it("page 1 is the bare pillar; later pages carry ?page=", () => {
    expect(shopPageHref("shop", 1)).toBe("/shop");
    expect(shopPageHref("shop", 2)).toBe("/shop?page=2");
  });

  it("reads the page from the URL inside [1, pageCount], as the server clamps", () => {
    expect(shopCurrentPage(null, 3)).toBe(1);
    expect(shopCurrentPage("2", 3)).toBe(2);
    expect(shopCurrentPage("9", 3)).toBe(3);
    expect(shopCurrentPage("0", 3)).toBe(1);
    expect(shopCurrentPage("abc", 3)).toBe(1);
  });

  it("each page is canonical to itself, with rel prev/next where a neighbour exists", () => {
    const one = shopIndexHead({
      pillarSlug: "shop",
      siteDomain: "rockstarblends.com",
      currentPage: 1,
      pageCount: 2,
    });
    expect(one).toEqual({
      canonicalUrl: "https://rockstarblends.com/shop",
      prevUrl: null,
      nextUrl: "https://rockstarblends.com/shop?page=2",
    });
    const two = shopIndexHead({
      pillarSlug: "shop",
      siteDomain: "rockstarblends.com",
      currentPage: 2,
      pageCount: 2,
    });
    expect(two.canonicalUrl).toBe("https://rockstarblends.com/shop?page=2");
    expect(two.prevUrl).toBe("https://rockstarblends.com/shop");
    expect(two.nextUrl).toBeNull();
    // One page: canonical only.
    expect(
      shopIndexHead({
        pillarSlug: "shop",
        siteDomain: "x.test",
        currentPage: 1,
        pageCount: 1,
      }),
    ).toEqual({
      canonicalUrl: "https://x.test/shop",
      prevUrl: null,
      nextUrl: null,
    });
  });

  it("the module opts into the window and owns its canonical, and draws core's one pager", () => {
    const entry = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    expect(entry).toMatch(/windowedIndex: true,/);
    expect(entry).toMatch(/ownsCanonical: true,/);
    const shop = readFileSync(
      new URL("./ShopIndex.tsx", import.meta.url),
      "utf8",
    );
    expect(shop).toMatch(/<IndexPager/);
    expect(shop).toMatch(/prev="← Previous"/);
    expect(shop).toMatch(/next="Next →"/);
    // Not a copy of the blog's pager markup.
    expect(shop).not.toMatch(/aria-label="Blog pages"/);
  });
});
