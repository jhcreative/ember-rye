import { describe, expect, it } from "vitest";

import type { components } from "./api/types.gen";
import {
  heroHasCode,
  heroTextFieldsOf,
  heroTextPatch,
  heroTextViewOf,
  type HeroTextFields,
} from "./hero-text";
import { buildIife, scopeCss, HERO_CODE_SCOPE_ATTR } from "./scope.server";

type HeroTextSchema = components["schemas"]["HeroText"];
type HeroCode = NonNullable<HeroTextSchema["code"]>;

// Build against the REAL wire shape — the generated contract requires the three text
// slots and all three code buffers, so a hand-written partial would type-check only in
// the test and misrepresent what a server response actually looks like.
const hero = (over: Partial<HeroTextSchema> = {}): HeroTextSchema => ({
  eyebrow: "",
  headline: "",
  body: "",
  cta: null,
  code: null,
  ...over,
});
const code = (over: Partial<HeroCode> = {}): HeroCode => ({
  type: "code",
  html: "",
  js: "",
  scss: "",
  ...over,
});

// HERO-02 — the Text Hero's projection, and the scope separation the code slot needs.
//
// This file is where the composition's logic is actually testable. There is no
// component-test tooling in this template (vitest is node-only, no jsdom), so anything
// left inside TextHero.tsx could only be exercised through a Docker instance — which is
// why the projection lives in app/lib at all.

describe("heroTextViewOf — what actually renders", () => {
  it("returns null for nothing to render", () => {
    expect(heroTextViewOf(null)).toBeNull();
    expect(heroTextViewOf(undefined)).toBeNull();
    expect(heroTextViewOf(hero())).toBeNull();
    expect(heroTextViewOf(hero({ eyebrow: "  ", headline: "\n", body: "   " }))).toBeNull();
  });

  it("keeps a single filled slot — one of five is a hero", () => {
    expect(heroTextViewOf(hero({ eyebrow: "From the founder" }))).toEqual({
      eyebrow: "From the founder",
      headline: "",
      paragraphs: [],
      cta: null,
    });
  });

  it("splits body copy on blank lines, not on single newlines", () => {
    // A single newline is a wrapped line in a textarea, not a paragraph break. Getting
    // this wrong would shatter ordinary typed copy into one paragraph per visual line.
    const v = heroTextViewOf(
      hero({ body: "First paragraph\nstill the first.\n\nSecond paragraph." }),
    );
    expect(v?.paragraphs).toEqual([
      "First paragraph\nstill the first.",
      "Second paragraph.",
    ]);
  });

  it("collapses runs of blank lines and tolerates CRLF", () => {
    const v = heroTextViewOf(hero({ body: "One.\r\n\r\n\r\n   \r\n\r\nTwo." }));
    expect(v?.paragraphs).toEqual(["One.", "Two."]);
  });

  it("drops a CTA missing EITHER half", () => {
    // The same rule the Section CTA renders by and the publish gate counts by. A label
    // with nowhere to go would render a button that does nothing (PQ-5).
    expect(
      heroTextViewOf(hero({ headline: "H", cta: { type: "cta", label: "Go" } }))?.cta,
    ).toBeNull();
    expect(
      heroTextViewOf(hero({ headline: "H", cta: { type: "cta", label: "", href: "/x" } }))?.cta,
    ).toBeNull();
    expect(
      heroTextViewOf(hero({ headline: "H", cta: { type: "cta", label: " Go ", href: "/x" } }))
        ?.cta,
    ).toEqual({ label: "Go", href: "/x" });
  });

  it("a CTA alone is enough to render a hero", () => {
    const v = heroTextViewOf(hero({ cta: { type: "cta", label: "Book", href: "/contact" } }));
    expect(v).not.toBeNull();
    expect(v?.headline).toBe("");
  });

  it("does not treat a code-only composition as copy", () => {
    // A hero whose ONLY slot is code has no copy to project — the view is null and the
    // caller renders the code slot alone. Returning an empty view instead would emit an
    // empty copy column beside it.
    expect(heroTextViewOf(hero({ code: code({ html: "<div/>" }) }))).toBeNull();
    expect(heroHasCode(hero({ code: code({ html: "<div/>" }) }))).toBe(true);
  });
});

describe("heroHasCode", () => {
  it("counts any of the three buffers, and no empty one", () => {
    expect(heroHasCode(null)).toBe(false);
    expect(heroHasCode(hero({ code: code() }))).toBe(false);
    expect(heroHasCode(hero({ code: code({ html: "  " }) }))).toBe(false);
    expect(heroHasCode(hero({ code: code({ scss: ".a{color:red}" }) }))).toBe(true);
    expect(heroHasCode(hero({ code: code({ js: "root.x()" }) }))).toBe(true);
  });
});

describe("the hero code slot's scope anchor", () => {
  // The bug this prevents is silent in both directions, which is why it is pinned here
  // rather than left to review: buildIife resolves its root with querySelector (FIRST
  // match in document order, and the hero renders before the page body), and
  // slider-enhance.ts queries the BARE [data-page]. Sharing the page's anchor would not
  // error — it would just hand the page's own script the hero element, and hand the
  // slider enhancer the wrong container.
  it("is not data-page", () => {
    expect(HERO_CODE_SCOPE_ATTR).not.toBe("data-page");
  });

  it("scopes css and js to the SAME non-page anchor", () => {
    const css = scopeCss(".card { color: red }", "about", HERO_CODE_SCOPE_ATTR);
    expect(css).toContain('[data-hero-code="about"] .card');
    expect(css).not.toContain("[data-page=");

    const iife = buildIife("root.querySelector('.card')", "about", HERO_CODE_SCOPE_ATTR);
    expect(iife).toContain("document.querySelector('[data-hero-code=\"about\"]')");
    expect(iife).not.toContain("[data-page=");
  });

  it("leaves the page's own scoping untouched by default", () => {
    // The default must not have moved: every existing caller passes no attribute.
    expect(scopeCss(".x { color: red }", "blk")).toContain('[data-page="blk"] .x');
    expect(buildIife("x()", "blk")).toContain("document.querySelector('[data-page=\"blk\"]')");
  });
});

describe("heroTextPatch — the editor's save boundary", () => {
  const fields = (over: Partial<HeroTextFields> = {}): HeroTextFields => ({
    hero_eyebrow: "",
    hero_headline: "",
    hero_body: "",
    hero_cta_label: "",
    hero_cta_href: "",
    hero_code_html: "",
    hero_code_scss: "",
    hero_code_js: "",
    ...over,
  });

  it("stores an honest null when nothing is filled", () => {
    // PQ-21: an author who picks the layout and types nothing must not persist five
    // empty strings that read back as an authored hero.
    expect(heroTextPatch(fields())).toEqual({ hero_text: null });
    expect(heroTextPatch(fields({ hero_headline: "   " }))).toEqual({ hero_text: null });
  });

  it("OMITS an empty code slot — the role gate makes this load-bearing", () => {
    // `hero_text.code`'s mere PRESENCE demands editor tier (core/content_privilege:
    // placing an empty raw-code surface is claiming a capability). If the editor always
    // sent code:{html:"",js:"",scss:""}, every save an `author` made on a Text Hero page
    // would 403 and the feature would be silently editor-only. This is that regression's
    // tripwire.
    const patch = heroTextPatch(fields({ hero_headline: "Hello" }));
    expect(patch.hero_text?.code).toBeNull();
  });

  it("sends the code slot whole once any buffer is filled", () => {
    const patch = heroTextPatch(fields({ hero_code_scss: ".q { color: red }" }));
    expect(patch.hero_text?.code).toEqual({
      type: "code",
      html: "",
      js: "",
      scss: ".q { color: red }",
    });
  });

  it("preserves code whitespace but trims the copy", () => {
    // Indentation is meaningful in a stylesheet and meaningless at the head of a headline.
    const patch = heroTextPatch(
      fields({ hero_headline: "  Hi  ", hero_code_html: "  <div/>  " }),
    );
    expect(patch.hero_text?.headline).toBe("Hi");
    expect(patch.hero_text?.code?.html).toBe("  <div/>  ");
  });

  it("keeps a half-filled CTA so the author can finish it, and drops an empty one", () => {
    expect(heroTextPatch(fields({ hero_cta_label: "Book" })).hero_text?.cta).toEqual({
      type: "cta",
      label: "Book",
      href: null,
    });
    expect(heroTextPatch(fields({ hero_headline: "H" })).hero_text?.cta).toBeNull();
  });

  it("round-trips through heroTextFieldsOf", () => {
    const original = fields({
      hero_eyebrow: "From the founder",
      hero_headline: "We built this.",
      hero_body: "One.\n\nTwo.",
      hero_cta_label: "Read on",
      hero_cta_href: "/about",
      hero_code_html: "<div/>",
      hero_code_scss: ".a{}",
      hero_code_js: "root.x()",
    });
    expect(heroTextFieldsOf(heroTextPatch(original).hero_text)).toEqual(original);
  });
});
