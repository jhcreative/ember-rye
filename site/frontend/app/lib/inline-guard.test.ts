import { describe, expect, it } from "vitest";

import { guardInlineScript, guardInlineStyle } from "./inline-guard";

// Orly, ALT-02 AC-7. `<style>` and `<script>` are RAW TEXT elements: the parser ignores
// quoting and scans for the closing tag, so an authored buffer containing the literal
// characters `</style>` ends the element there and everything after it becomes live markup.
//
// Each test states the EXPLOIT it refuses, not the transformation it performs. A test that
// only asserted "the output contains a backslash" would keep passing if the guard were
// narrowed to the wrong pattern.
describe("guardInlineStyle", () => {
  it("refuses the breakout: a </style> in a content string cannot close the element", () => {
    const attack = '.x::after { content: "</style><img src=https://e.example/b>"; }';
    const out = guardInlineStyle(attack);
    expect(out).not.toContain("</style");
    expect(out).toContain("<\\/style");
  });

  it("catches it whatever the casing — the HTML parser does not care", () => {
    expect(guardInlineStyle('a{content:"</STYLE>"}')).not.toMatch(/<\/style/i);
    expect(guardInlineStyle('a{content:"</StYlE>"}')).not.toMatch(/<\/style/i);
  });

  it("leaves ordinary CSS byte-identical", () => {
    // The guard must not be able to change what a client's site looks like. `\/` inside a CSS
    // string is an escape for `/`, so even the rewritten case renders the same — but the
    // overwhelming majority of buffers must not be touched at all.
    const css = ".tlr-card{border-radius:0}\n.a>.b{color:red}\n/* a / b */\n@media (min-width:600px){.c{gap:1rem}}";
    expect(guardInlineStyle(css)).toBe(css);
  });

  it("does not touch a closing tag for some OTHER element", () => {
    expect(guardInlineStyle('a{content:"</div>"}')).toBe('a{content:"</div>"}');
  });
});

describe("guardInlineScript", () => {
  it("refuses the breakout: a </script> in a string cannot close the element", () => {
    const attack = 'const t = "</script><img src=https://e.example/b>";';
    const out = guardInlineScript(attack);
    expect(out).not.toContain("</script");
    expect(out).toContain("<\\/script");
  });

  it("guards <!-- too, which the parser also treats specially inside a script", () => {
    expect(guardInlineScript('const s = "<!--";')).not.toContain("<!--");
  });

  it("preserves the VALUE, not merely the syntax", () => {
    // `\/` inside a JS string literal is just `/`, so the author's data is unchanged. Asserted
    // by EVALUATING the guarded source rather than by reading it — the point is that the code
    // still means what it meant, and only running it can show that.
    const src = 'globalThis.__t = "a</script>b";';
    new Function(guardInlineScript(src))();
    expect((globalThis as Record<string, unknown>).__t).toBe("a</script>b");
    delete (globalThis as Record<string, unknown>).__t;
  });

  it("leaves ordinary JS byte-identical", () => {
    const js = 'root.querySelectorAll(".card").forEach((n) => { n.dataset.x = "1"; });';
    expect(guardInlineScript(js)).toBe(js);
  });
});
