import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Henry, 2026-12-01: a module pillar's index (/blog) opened its one-line standfirst with the
// lead panel's drop cap, which had nothing to sink into and read as "W hat we cooked". The cap
// stays on every page that opens prose; the module index resets it.
const scss = readFileSync(join(__dirname, "..", "app.scss"), "utf8");

function ruleBody(selector: string): string {
  const at = scss.indexOf(`${selector} {`);
  expect(at, `${selector} has a rule in app.scss`).toBeGreaterThan(-1);
  return scss.slice(at, scss.indexOf("}", at));
}

describe("the lead drop cap", () => {
  it("still floats on a page's lead panel", () => {
    expect(ruleBody(".tlr-section--lead > p:first-of-type::first-letter")).toMatch(/float:\s*left/);
  });
  it("is reset on a module pillar's index", () => {
    const body = ruleBody(".tlr-page-column--module .tlr-section--lead > p:first-of-type::first-letter");
    expect(body).toMatch(/float:\s*none/);
    expect(body).toMatch(/font:\s*inherit/);
  });
});
