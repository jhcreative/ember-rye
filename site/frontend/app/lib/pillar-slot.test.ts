// ALBUM-03 pillar child CARD GRID emitter — Jen's test contract §2 (EM-1…EM-13).
// Contract: docs/testing/2026-07-24-ALBUM-03-test-contract.md
//
// The emitter is a pure (parentSlug, children[]) → html string function, so nearly all
// of this story's risk retires here — cheaply and exhaustively. What CANNOT be proven
// at this level, and is therefore the e2e's job (album-card-grid.spec.ts):
//   • that the ?w=400&ar=4x3 URL actually returns a CROPPED image. The backend serves a
//     200 UNCROPPED image for any width outside {400,900}, so asserting the src string
//     here proves the request, never the response (E2E-2 reads the decoded pixel ratio).
//   • keyboard/focus order (E2E-6) — axe explicitly does not cover it.
//
// Level: render-unit (the section-render.test.ts / gallery-render.test.ts pattern — data
// in, an HTML string out, assert toContain/.not.toContain). No shared mutable state (PQ-7).

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { composePillarHtml, type ChildLink } from "./pillar-slot";
import { CROP_WIDTHS } from "./media-url";

// ── Factories ─────────────────────────────────────────────────────────────────

const child = (over: Partial<ChildLink> = {}): ChildLink => ({
  slug: "web",
  title: "Web Design",
  cardMediaId: null,
  cardFocalX: null,
  cardFocalY: null,
  summary: null,
  status: "published",
  ...over,
});

const UUID_A = "3cdd055a-1400-4574-91ba-38fcae0b1d5e";
const UUID_B = "a690f828-30a9-4017-811b-6e8000d64421";
const UUID_C = "444bb498-e217-4656-8550-0a753f87adea";

/** Compose with no authored slot → the grid is appended (the EM-12 default path). */
const grid = (children: ChildLink[], parent = "services") =>
  composePillarHtml("<h1>Services</h1>", parent, children);

const cardCount = (html: string) => html.match(/<li class="tlr-page-card/g)?.length ?? 0;

describe("ALBUM-03 · card grid emitter", () => {
  // EM-1 — the happy path: every child covered, order preserved, one link each.
  it("EM-1: renders one card per child, in the given order, each a single link", () => {
    const html = grid([
      child({ slug: "a", title: "Alpha", cardMediaId: UUID_A }),
      child({ slug: "b", title: "Beta", cardMediaId: UUID_B }),
      child({ slug: "c", title: "Gamma", cardMediaId: UUID_C }),
    ]);
    expect(cardCount(html)).toBe(3);
    // Children arrive already in sort_order from the backend; we must not re-sort.
    expect(html.indexOf("Alpha")).toBeLessThan(html.indexOf("Beta"));
    expect(html.indexOf("Beta")).toBeLessThan(html.indexOf("Gamma"));
    // Exactly one anchor per card — one tab stop, one click target (PQ-10).
    expect(html.match(/<a class="tlr-page-card-link"/g)).toHaveLength(3);
    expect(html).toContain('href="/services/a"');
  });

  // EM-2 — THE constant-form case (Jony's review). A coverless child is not a
  // title-only card and not a placeholder: the 4:3 block carries the name as cover art.
  it("EM-2: a coverless child renders the typographic cover — no <img>, never omitted", () => {
    const html = grid([child({ slug: "winter", title: "Winter Sessions" })]);
    expect(cardCount(html)).toBe(1);
    expect(html).not.toContain("<img");
    // The specific failure modes this replaces — a broken image or an empty src.
    expect(html).not.toContain('src=""');
    expect(html).toContain('class="tlr-page-card-cover-type" aria-hidden="true"');
    expect(html).toContain("Winter Sessions");
    // The media block still exists, so the card keeps its shape in a mixed grid.
    expect(html).toContain('class="tlr-page-card-media"');
    // The cover element IS the signal — there is deliberately no `--no-cover` modifier
    // class, because under the constant form it would style nothing (see EM-13).
  });

  // EM-3 — both card shapes coexist without either being dropped or reordered.
  it("EM-3: a mixed grid keeps both card forms and the source order", () => {
    const html = grid([
      child({ slug: "a", title: "Covered", cardMediaId: UUID_A }),
      child({ slug: "b", title: "Bare" }),
      child({ slug: "c", title: "Also Covered", cardMediaId: UUID_C }),
    ]);
    expect(cardCount(html)).toBe(3);
    expect(html.match(/<img/g)).toHaveLength(2);
    expect(html.match(/tlr-page-card-cover-type/g)).toHaveLength(1);
    expect(html.indexOf("Covered")).toBeLessThan(html.indexOf("Bare"));
  });

  // EM-4 — a set focal point must reach the URL, or the crop ignores the author's choice.
  it("EM-4: a set focal point appends fx/fy", () => {
    const html = grid([child({ cardMediaId: UUID_A, cardFocalX: 0.25, cardFocalY: 0.75 })]);
    expect(html).toContain("fx=0.25");
    expect(html).toContain("fy=0.75");
  });

  // EM-5 — the honest-null case. `null` means "auto-centre" and is expressed by OMITTING
  // the param; sending fx=0.5 would pin the value AND fragment the server crop cache.
  it("EM-5: an unset focal point omits fx/fy entirely — never null, never a 0.5 default", () => {
    const html = grid([child({ cardMediaId: UUID_A })]);
    expect(html).not.toContain("fx=");
    expect(html).not.toContain("fy=");
  });

  // EM-6 — asserted against the ALLOWLIST CONSTANT, not a literal, so the test and the
  // backend's CROP_VARIANT_WIDTHS cannot drift apart silently.
  it("EM-6: the cover requests an allowlisted crop width at 4:3, in src and srcset", () => {
    const [w1x, w2x] = CROP_WIDTHS;
    const html = grid([child({ cardMediaId: UUID_A })]);
    // NOTE the `&amp;` — the query separator is HTML-escaped because it is inside an
    // attribute value, which is correct and is what the browser decodes back to `&`.
    // Asserting the raw `&` here would fail against correct output, so assert the
    // ENTITY form and keep a decoded view for readability.
    const decoded = html.replace(/&amp;/g, "&");
    expect(html).toContain(`?w=${w1x}&amp;ar=4x3`);
    expect(decoded).toContain(`?w=${w1x}&ar=4x3`);
    expect(decoded).toContain(`?w=${w2x}&ar=4x3`);
    expect(html).toContain(`${w1x}w`);
    expect(html).toContain(`${w2x}w`);
    // Nothing outside the allowlist may appear — a non-allowlisted width returns a
    // 200 UNCROPPED image with no error, the silent bug this guards.
    for (const bad of [300, 600, 1600]) expect(decoded).not.toContain(`?w=${bad}&ar=`);
  });

  // EM-7 — Orly's axis (AC-ALBUM03.03). The id is UUID-constrained twice over upstream;
  // this proves the RENDER is safe even if that ever regresses. Same corpus shape the
  // section/blockquote renderers use, so all four are provably consistent.
  it.each([
    ['a" onerror="alert(1)', "onerror="],
    ["</span><script>alert(1)</script>", "<script>"],
    ['x" style="background:url(javascript:1)', 'style="background'],
    ["../../etc/passwd", "../../etc/passwd"],
  ])("EM-7: a hostile card_media_id (%s) cannot break out of src=\"…\"", (hostile, forbidden) => {
    const html = grid([child({ cardMediaId: hostile })]);
    // The raw payload never survives: encodeURIComponent percent-encodes it into a
    // single path segment, then escapeHtml neutralises the quotes.
    expect(html).not.toContain(forbidden);
    expect(html).not.toContain(hostile);
    // The attribute is still well formed — exactly one src, still quoted.
    expect(html.match(/<img[^>]*\ssrc="/)).toBeTruthy();
  });

  // EM-8 — system data is escaped on the way into both the link text and the href.
  it("EM-8: a hostile title is escaped in the link text", () => {
    const html = grid([child({ title: "<script>alert(1)</script>", cardMediaId: UUID_A })]);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("EM-8b: a hostile title is escaped inside the typographic cover too", () => {
    // The coverless path renders the title a SECOND time, in the cover block — it must
    // be escaped there as well, not just in the label.
    //
    // What "safe" means here: the payload survives as inert TEXT, so the literal
    // substring `onerror=` is still present and that is fine — what must NOT survive is
    // the markup that would make it execute. So assert on the angle brackets and quotes
    // (the break-out characters), never on the absence of the word.
    const html = grid([child({ title: '"><img src=x onerror=alert(1)>' })]);
    // (Not asserting the absence of `"><` — that sequence occurs in ordinary markup
    // wherever an attribute closes before the next tag opens, e.g. `class="x"><a`.)
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain("&quot;&gt;");
    // Both renderings of the title — the cover and the label — are escaped.
    expect(html.match(/&lt;img/g)).toHaveLength(2);
  });

  // EM-9 — non-ASCII must survive the round trip and encode in the href.
  it("EM-9: unicode and emoji round-trip in the label and encode in the href", () => {
    const html = grid([child({ slug: "café-sessions", title: "Café Sessions 🎷" })]);
    expect(html).toContain("Café Sessions 🎷");
    expect(html).toContain(`href="/services/${encodeURIComponent("café-sessions")}"`);
  });

  // EM-10 — the no-children shape. (The `isPillar` guard that stops the emitter being
  // called at all lives in render-page.server.ts and is asserted in its own suite.)
  it("EM-10: zero children emits an empty grid, not a broken or absent one", () => {
    const html = grid([]);
    // Match on the class + the empty close, not the whole opening tag: the <ul> also
    // carries the track attributes, and pinning the exact tag makes every future attribute
    // a test failure rather than a decision.
    expect(html).toContain('<ul class="tlr-page-card-grid"');
    expect(html).toContain("></ul>");
    expect(cardCount(html)).toBe(0);
  });

  // EM-11 — the author controls WHERE the grid lands, and keeps their own attributes.
  it("EM-11: an authored <nav data-pillar-children> slot is populated, attrs preserved", () => {
    const authored =
      '<h1>Services</h1><nav data-pillar-children class="mine" aria-label="Our work">x</nav><p>after</p>';
    const html = composePillarHtml(authored, "services", [child({ cardMediaId: UUID_A })]);
    expect(html).toContain('class="mine"');
    expect(html).toContain('aria-label="Our work"');
    expect(html).toContain('<ul class="tlr-page-card-grid"');
    // The author's placeholder content inside the slot is replaced by the live grid.
    expect(html).not.toContain(">x<");
    // And the grid landed INSIDE the slot, before the trailing content.
    expect(html.indexOf("tlr-page-card-grid")).toBeLessThan(html.indexOf("<p>after</p>"));
  });

  // EM-12 — the append-fallback. The grid must never be silently lost (PQ-5).
  it("EM-12: with no slot the grid is appended in a landmark nav, never dropped", () => {
    const html = grid([child({ cardMediaId: UUID_A })]);
    expect(html).toContain('<nav class="tlr-pillar-children"');
    expect(html.indexOf("<h1>Services</h1>")).toBeLessThan(html.indexOf("tlr-page-card-grid"));
  });

  // EM-14 — the section names itself ON the page, and the landmark takes its name FROM
  // those visible words. The nav used to carry `aria-label="In this section"`, which nobody
  // could see; a second, invisible name is a second thing to keep true.
  it("EM-14: the grid has a visible heading and the nav is labelled by it", () => {
    const html = grid([child({ cardMediaId: UUID_A })]);
    expect(html).toContain('<h2 class="tlr-page-card-grid-title" id="tlr-section-nav-heading">');
    expect(html).toContain('aria-labelledby="tlr-section-nav-heading"');
    expect(html).not.toContain('aria-label="In this section"');
    // Heading before the list it introduces.
    expect(html.indexOf("tlr-page-card-grid-title")).toBeLessThan(
      html.indexOf('<ul class="tlr-page-card-grid"'),
    );
  });

  // EM-15 — the summary. An authored meta_description is shown; an unwritten one falls back
  // to the prompt rather than leaving a hole in the row (John, 2026-07-27).
  it("EM-15: an authored summary renders; a missing one falls back to the prompt", () => {
    const authored = grid([child({ cardMediaId: UUID_A, summary: "A night with Billie." })]);
    expect(authored).toContain(">A night with Billie.");
    expect(authored).not.toContain("Learn more…");

    const bare = grid([child({ cardMediaId: UUID_A })]);
    expect(bare).toContain(">Learn more…");
  });

  // EM-16 — whitespace-only is as good as unwritten. An author who cleared the field back
  // to a space must not get a blank line where a sentence belongs.
  it("EM-16: a blank summary falls back rather than rendering empty", () => {
    expect(grid([child({ summary: "   " })])).toContain(">Learn more…");
  });

  // EM-17 — the summary is escaped like every other authored string (the title already has
  // its own case above). meta_description reaches this emitter straight from the editor.
  it("EM-17: a hostile summary is escaped, not injected", () => {
    const html = grid([child({ summary: "<script>alert(1)</script>" })]);
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  // EM-18 — the forward Pointer (ADR-0019). Decorative: the card's single <a> is already
  // named by the title, so the mark must not add a second announcement.
  it("EM-18: each card carries a decorative right-facing Pointer", () => {
    const html = grid([child({ cardMediaId: UUID_A }), child({ slug: "b", title: "B" })]);
    expect(html.match(/tlr-page-card-arrow/g)).toHaveLength(2);
    expect(html).toContain("rotate(0deg)"); // right — the un-rotated base
    expect(html).toContain('<svg class="tlr-page-card-arrow" viewBox="0 0 16 16" aria-hidden="true"');
  });

  // EM-19 — the `sizes` hint must track the card's real width in app.scss. At the wrong
  // width the browser either over- or under-fetches; a stale hint is a silent perf
  // regression on the device that can least afford it.
  //
  // Updated 2026-08-26 (BACKLOG-0110) for John's 2026-08-15 breakpoint unification
  // (pillar-slot.ts:77-84): ONE row shape at every width now, so the hint is a single
  // pair rather than one value per regime — 120px at/below the shared mobile breakpoint
  // (640px), 280px above it.
  it("EM-19: the sizes hint matches the rendered slot at BOTH regimes", () => {
    expect(grid([child({ cardMediaId: UUID_A })])).toContain(
      'sizes="(max-width: 640px) 120px, 280px"',
    );
  });

  // EM-20 — the rail rides the SHARED slider shell, not a second implementation. The arrows
  // must be in the SERVER markup and born `is-hidden`: this html lands in a React
  // dangerouslySetInnerHTML container, where enhancer-injected nodes get wiped on re-sync
  // (the D-15 defect the shell exists to prevent).
  it("EM-20: the grid is wrapped in the shared slider shell with server-rendered arrows", () => {
    const html = grid([child({ cardMediaId: UUID_A })]);
    expect(html).toContain('<div class="tlr-slider">');
    expect(html).toContain('<div class="tlr-slider-track tlr-page-card-grid-track">');
    expect(html.match(/tlr-slider-arrow--/g)?.length).toBe(2); // one prev, one next
    // Born hidden, so with no JS there are no dead arrows (progressive enhancement).
    expect(html.match(/is-hidden/g)?.length).toBe(2);
  });

  // EM-13 — the regression guard for the exact defect ALBUM-03 fixed: the emitter wrote
  // `pillar-children-list` while the stylesheet targeted `.tlr-pillar-children-list`, so
  // the pillar list was UNSTYLED in production from UPM-03 until now. Every class the
  // emitter writes must be `tlr-`-prefixed AND actually matched by a rule in app.scss.
  it("EM-13: every emitted class is tlr-prefixed and has a rule in app.scss", () => {
    const html = composePillarHtml(
      "<h1>Services</h1>",
      "services",
      [child({ cardMediaId: UUID_A }), child({ slug: "bare", title: "Bare" })],
    );
    const emitted = new Set<string>();
    for (const m of html.matchAll(/class="([^"]+)"/g)) {
      for (const c of m[1].split(/\s+/)) if (c) emitted.add(c);
    }
    expect(emitted.size).toBeGreaterThan(0);

    const scss = readFileSync(join(__dirname, "..", "app.scss"), "utf8");
    // STATE classes owned by a shared primitive are exempt from the tlr- prefix rule: they
    // are that primitive's contract (`.tlr-slider-arrow.is-hidden`), tested where it lives,
    // and this emitter only passes them through by using the shell. The rule exists to catch
    // classes THIS file invents and forgets to style — the exact ALBUM-03 defect.
    // Also exempt: classes that are JS SELECTOR HOOKS rather than style hooks.
    // `.tlr-slider-track` is how slider-enhance.ts finds the scroller to measure; for a feed
    // the per-consumer second class beside it (`.tlr-feed-scroll`) is what carries the actual
    // overflow-x/scroll-snap treatment.
    // `.tlr-page-card-grid-track` (BACKLOG-0110 EM-13, investigated 2026-08-26) is that same
    // per-consumer hook for the pillar card grid, but — unlike `.tlr-feed-scroll` — it
    // genuinely carries NO rule of its own, and correctly so: since John's 2026-08-15 "ONE
    // shape, every width" change, `.tlr-page-card-grid` (the <ul> this track wraps) is a
    // permanent `flex-direction: column` stack, never a horizontal rail (app.scss ~1850). The
    // track div never overflows, so `slider-enhance.ts`'s own "nothing to scroll → neither
    // arrow" rule holds at every width and the shell's wrapping is inert here by design, not
    // by omission — no horizontal scroll/snap treatment is expected on this track, so none
    // is missing.
    const SHARED_STATE = new Set(["is-hidden", "tlr-slider-track", "tlr-page-card-grid-track"]);
    const unprefixed = [...emitted].filter((c) => !c.startsWith("tlr-") && !SHARED_STATE.has(c));
    expect(unprefixed, "emitted classes must be tlr-prefixed").toEqual([]);
    const unstyled = [...emitted].filter((c) => !SHARED_STATE.has(c) && !scss.includes(`.${c}`));
    expect(unstyled, "every emitted class needs a rule in app.scss").toEqual([]);
  });

  // The orphaned rules the fix removed must stay removed. Comments are stripped first —
  // the replacement block deliberately NAMES the old selector to explain why it went, and
  // a prose mention is not a live rule.
  it("EM-13b: the dead .tlr-pillar-children-list rules are gone from app.scss (DOD-4)", () => {
    const scss = readFileSync(join(__dirname, "..", "app.scss"), "utf8")
      .replace(/\/\/.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(scss).not.toContain(".tlr-pillar-children-list");
  });
});
