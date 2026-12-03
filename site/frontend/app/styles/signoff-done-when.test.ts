// The open "Done when" items of the Ember & Rye sign-off tickets (RTS-1, 2026-12-02), each held in
// the COMPILED CSS the browser receives, not in the source's spelling of it: a rule that only reads
// right in Sass (a mixin, a `#{}`, a container query) is checked as it comes out.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import postcss, { type Root, type Rule } from "postcss";
import * as sass from "sass";
import { describe, expect, it } from "vitest";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODULES = path.resolve(APP, "..", "..", "..", "modules");

// A module stylesheet `@use`s "../../styles/…", which resolves only where the scaffold vendors it
// (app/modules/<name>/). Here it is compiled against the template's own styles directory.
function compileModule(rel: string): Root {
  const src = readFileSync(path.join(MODULES, rel), "utf8").replaceAll('"../../styles/', '"');
  return postcss.parse(
    sass.compileString(src, {
      loadPaths: [path.join(APP, "styles")],
      style: "expanded",
      logger: sass.Logger.silent,
    }).css,
  );
}
const compileApp = (): Root =>
  postcss.parse(
    sass.compile(path.join(APP, "app.scss"), { style: "expanded", logger: sass.Logger.silent }).css,
  );

/** Every declaration of `prop` on rules whose selector is exactly `selector`, with its at-rules. */
function decls(root: Root, selector: string, prop: string) {
  const out: { value: string; at: string }[] = [];
  root.walkRules((r: Rule) => {
    if (!r.selectors.includes(selector)) return;
    r.walkDecls(prop, (d) => {
      const at: string[] = [];
      for (let p = r.parent; p && p.type === "atrule"; p = p.parent) {
        at.unshift(`@${(p as { name: string }).name} ${(p as { params: string }).params}`);
      }
      out.push({ value: d.value, at: at.join(" ") });
    });
  });
  return out;
}
const value = (root: Root, selector: string, prop: string) => {
  const all = decls(root, selector, prop).filter((d) => d.at === "");
  expect(all.length, `no top-level ${prop} on ${selector}`).toBeGreaterThan(0);
  return all[all.length - 1].value;
};

const app = compileApp();

describe("BACKLOG-0553 X4: the quote's opening mark", () => {
  it("rides down to just above the words with a taller quote, and sits where it did without one", () => {
    // Unset, --tlr-quote-pad is 0 and max() is 0: the mark keeps `top: 0`, where it always was.
    expect(value(app, ".tlr-quote-text::before", "top")).toBe(
      "max(0px, var(--tlr-quote-pad, 0px) - 4rem)",
    );
    expect(value(app, ".tlr-quote-text::before", "position")).toBe("absolute");
  });
});

describe("BACKLOG-0561 C1: the open cart drawer dims the page", () => {
  const cart = compileModule("ecom/frontend-react/cart.scss");
  it("a spread shadow on the open drawer is the scrim, and [hidden] removes the drawer and it", () => {
    const shadow = value(cart, ".tlr-cart-drawer", "box-shadow");
    expect(shadow).toMatch(/0 0 0 100vmax color-mix\(in srgb, #[0-9a-f]{6} 35%, transparent\)/);
    expect(value(cart, ".tlr-cart-drawer[hidden]", "display")).toBe("none");
  });
});

describe("BACKLOG-0562 V3: six or more cards, or a narrow column, keep the 22rem rail", () => {
  it("the rail is the base rule, and only two to five cards in a wide enough column share the row", () => {
    expect(value(app, ".tlr-feed-scroll", "grid-auto-columns")).toBe("min(78%, 22rem)");
    const rows = app.nodes.length; // non-empty parse, so the queries below read a real tree
    expect(rows).toBeGreaterThan(0);
    const fits: string[] = [];
    app.walkAtRules("container", (at) => {
      at.walkRules((r) => {
        if (r.selector.includes(".tlr-feed-scroll:has(> .tlr-feed-card:last-child:nth-child(")) {
          fits.push(`${at.params} ${r.selector.match(/nth-child\((\d+)\)/)?.[1]}`);
        }
      });
    });
    // Exactly the counts 2..5, each behind its own min-width: no rule for 1 or for 6 and up, so
    // those keep the rail, and below each threshold the rule does not apply.
    expect(fits.map((f) => f.split(" ").pop())).toEqual(["2", "3", "4", "5"]);
    for (const f of fits) expect(f).toMatch(/^\(min-width: [\d.]+rem\) \d$/);
  });
});

describe("BACKLOG-0569: 44px hit regions and the cart count", () => {
  it("#6 the footer links and a card's \"Choose options\" are 44px to hit", () => {
    expect(value(app, ".tlr-footer-nav a", "--tlr-hit-target")).toBe("44px");
    expect(value(app, ".tlr-feed-cta", "--tlr-hit-target")).toBe("44px");
    expect(value(app, ".tlr-feed-cta::after", "min-width")).toBe("44px");
  });
  it("#6 the directory card's \"i\" has a centred 44px region round its 22px mark", () => {
    const providers = compileModule("providers/frontend-react/ProviderSearch.module.scss");
    let found = false;
    providers.walkRules((r) => {
      if (!r.selector.endsWith("::before")) return;
      const w = r.nodes.find((n) => n.type === "decl" && n.prop === "width");
      const h = r.nodes.find((n) => n.type === "decl" && n.prop === "height");
      if (w && h && "value" in w && "value" in h && w.value === "44px" && h.value === "44px") {
        found = true;
      }
    });
    expect(found).toBe(true);
  });
  it("#7 the cart count is inline-block, so its link's underline never draws under the number", () => {
    const cart = compileModule("ecom/frontend-react/cart.scss");
    expect(value(cart, ".tlr-cart-button__count", "display")).toBe("inline-block");
  });
});

describe("BACKLOG-0570 #5: a product's offer is at least the column's width", () => {
  it("width is max(100%, …), so a wider column never leaves the offer narrower than it", () => {
    const sellable = compileModule("ecom/frontend-react/sellable.scss");
    expect(value(sellable, ".tlr-sellable__offer", "width")).toMatch(/^max\(100%, min\(/);
  });
});

describe("BACKLOG-0567 #4: the directory holds still while it loads", () => {
  const providers = compileModule("providers/frontend-react/ProviderSearch.module.scss");
  it("the pending filter area reserves one chip row, 36px", () => {
    expect(value(providers, ".filters[data-pending]", "min-height")).toBe("36px");
  });
  it("the count pill is pulled into the h1's line, so it adds no height", () => {
    expect(value(providers, ".countBadge", "margin-block")).toBe("-0.5em");
  });
});

describe("BACKLOG-0550 #3: the skeleton's timing and motion", () => {
  const providers = compileModule("providers/frontend-react/ProviderSearch.module.scss");
  it("is invisible for its first 150ms, then shows", () => {
    expect(value(providers, ".skeleton", "visibility")).toBe("hidden");
    expect(value(providers, ".skeleton", "animation")).toBe(
      "providers-skeleton-show 0s linear 150ms forwards",
    );
  });
  it("ripples, and the ripple stops under reduced motion", () => {
    expect(value(providers, ".bar", "animation")).toMatch(/^providers-skeleton-ripple /);
    const reduced = decls(providers, ".bar", "animation").filter((d) =>
      d.at.includes("prefers-reduced-motion: reduce"),
    );
    expect(reduced.map((d) => d.value)).toEqual(["none"]);
    const portrait = decls(providers, ".skeleton .portrait", "animation").filter((d) =>
      d.at.includes("prefers-reduced-motion: reduce"),
    );
    expect(portrait.map((d) => d.value)).toEqual(["none"]);
  });
});
