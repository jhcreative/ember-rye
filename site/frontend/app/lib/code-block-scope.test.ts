/**
 * BACKLOG-0424 — Code blocks: each block's JS in its own scope (AC-1), and a selector that starts
 * at the document (`:root`, `html`, `body`) scoped after that start instead of matching nothing
 * (AC-2). The JS is EXECUTED here, not string-matched: the bug was a page script that did not run.
 */
import { describe, expect, it, vi } from "vitest";

import { buildIife, isolateBlockJs, scopeCss } from "./scope.server";

/** Run a rendered page script against a stand-in document whose region is `root`. */
function run(script: string, root: Record<string, unknown>, log = vi.fn()) {
  const document = { querySelector: () => root };
  new Function("document", "console", script)(document, { error: log });
  return log;
}

describe("BACKLOG-0424 AC-1 — each Code block's JS runs in its own scope", () => {
  it("two blocks that both declare the same top-level const both run", () => {
    const root: Record<string, unknown> = {};
    const script = buildIife(
      isolateBlockJs([
        { js: "const x = 1; root.first = x;", block: 2 },
        { js: "const x = 2; root.second = x;", block: 5 },
      ]),
      "about",
    );
    run(script, root);
    expect(root).toEqual({ first: 1, second: 2 });
  });

  it("a block that throws logs its error, named by its place in the stack, and the next still runs", () => {
    const root: Record<string, unknown> = {};
    const log = run(
      buildIife(
        isolateBlockJs([
          { js: "throw new Error('boom');", block: 3 },
          { js: "root.after = true;", block: 4 },
        ]),
        "about",
      ),
      root,
    );
    expect(root.after).toBe(true);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toBe("[tailor] code block 3:");
  });

  it("every block still sees the page's region as `root`", () => {
    const root: Record<string, unknown> = { hits: 0 };
    run(
      buildIife(
        isolateBlockJs([
          { js: "root.hits += 1;", block: 1 },
          { js: "root.hits += 1;", block: 2 },
        ]),
        "about",
      ),
      root,
    );
    expect(root.hits).toBe(2);
  });

  it("no Code block JS → the same empty IIFE as before (byte-equivalent to an empty Code-mode page)", () => {
    expect(buildIife(isolateBlockJs([]), "about")).toBe(buildIife("", "about"));
  });
});

describe("BACKLOG-0424 AC-2 — `:root`, `html` and `body` scope after the document, not before it", () => {
  it(":root → the region itself, so custom properties apply to everything in it", () => {
    expect(scopeCss(":root{--ink:red}", "about")).toBe(':root [data-page="about"]{--ink:red}');
  });

  it("html and body → the region, the element name kept so the rule still means what it says", () => {
    expect(scopeCss("html{font-size:20px}", "about")).toBe(
      'html [data-page="about"]{font-size:20px}',
    );
    expect(scopeCss("body{margin:0}", "about")).toBe('body [data-page="about"]{margin:0}');
  });

  it("a theme class on html keeps working: the condition stays on html, the subject in the region", () => {
    expect(scopeCss("html.dark .card{color:#fff}", "about")).toBe(
      'html.dark [data-page="about"] .card{color:#fff}',
    );
    expect(scopeCss("html > body .card{color:#fff}", "about")).toBe(
      'html > body [data-page="about"] .card{color:#fff}',
    );
    expect(scopeCss(":root:has(.x) .y{a:b}", "about")).toBe(':root:has(.x) [data-page="about"] .y{a:b}');
  });

  it("inside a list and an at-rule, each selector is decided on its own", () => {
    expect(scopeCss(".a, :root{--b:2}", "about")).toBe(
      '[data-page="about"] .a, :root [data-page="about"]{--b:2}',
    );
    expect(scopeCss("@media (min-width:1px){:root{--c:3}}", "about")).toBe(
      '@media (min-width:1px){:root [data-page="about"]{--c:3}}',
    );
  });

  it("anything else is prefixed exactly as before", () => {
    expect(scopeCss(".card{a:b}", "about")).toBe('[data-page="about"] .card{a:b}');
    expect(scopeCss(".a :root{a:b}", "about")).toBe('[data-page="about"] .a :root{a:b}');
    expect(scopeCss("html::before{a:b}", "about")).toBe('[data-page="about"] html::before{a:b}');
    expect(scopeCss("htmlish{a:b}", "about")).toBe('[data-page="about"] htmlish{a:b}');
  });

  it("a document part followed by ~ or + never reaches the region's siblings (PR #266 review)", () => {
    // Scoped after the document part, these would select elements AFTER the region, outside it.
    expect(scopeCss("html ~ .x{a:b}", "about")).toBe('[data-page="about"] html ~ .x{a:b}');
    expect(scopeCss("body + .x{a:b}", "about")).toBe('[data-page="about"] body + .x{a:b}');
    expect(scopeCss(":root + *{a:b}", "about")).toBe('[data-page="about"] :root + *{a:b}');
    expect(scopeCss("html body ~ .x{a:b}", "about")).toBe('[data-page="about"] html body ~ .x{a:b}');
    // A child combinator after the document part still scopes after it: the subject is a child of the region.
    expect(scopeCss("html > .x{a:b}", "about")).toBe('html [data-page="about"] > .x{a:b}');
  });

  it("the hero code slot gets the same rule on its own anchor", () => {
    expect(scopeCss(":root{--a:1}", "about", "data-hero-code")).toBe(
      ':root [data-hero-code="about"]{--a:1}',
    );
  });
});
