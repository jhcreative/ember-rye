import { describe, expect, it } from "vitest";

import { type CodeBlock, isUntouchedStarter, nextFeatureNumber, starterCodeBlock } from "./code-block";
import { dropIncompleteOuterBlocks, heldBackReason, savedBlockAtRisk } from "./held-back";
import { emptyLeafBlock } from "./block-choices";

// BACKLOG-0437 — a new Code block opens with a numbered starter (AC-4), the number is the next
// free one on the page, and a block left as its starter is held back like an empty one (AC-5).

const code = (html = "", scss = "", js = ""): CodeBlock => ({ type: "code", html, scss, js });

describe("the starter (AC-4)", () => {
  it("is the container, its rule and a script for each copy, named feature-N", () => {
    expect(starterCodeBlock(3)).toEqual({
      type: "code",
      html: '<div class="feature-3">\n  \n</div>',
      scss: ".feature-3 {\n  \n}",
      js: 'document.querySelectorAll(".feature-3").forEach((block) => {\n  \n});',
    });
  });

  it("one click on Code inserts the starter for the next free N on the page", () => {
    expect(emptyLeafBlock("code")).toEqual(starterCodeBlock(1));
    const page = [{ type: "section" }, starterCodeBlock(1), code('<div class="feature-4"></div>')];
    expect(emptyLeafBlock("code", page)).toEqual(starterCodeBlock(5));
  });
});

describe("the next free feature-N", () => {
  it("is 1 on a page with no Code block, or none naming a feature", () => {
    expect(nextFeatureNumber([])).toBe(1);
    expect(nextFeatureNumber([{ type: "section" }, code("<p>hi</p>", ".card {}", "")])).toBe(1);
  });

  it("is one past the highest N in any buffer of any Code block", () => {
    expect(nextFeatureNumber([code("", ".feature-2 { color: red }"), code("", "", 'q(".feature-12")')])).toBe(13);
  });

  it("reads only Code blocks, and only whole feature-N names", () => {
    const sample = { type: "code_sample", code: "feature-99" };
    expect(nextFeatureNumber([sample, code('<div class="myfeature-7 feature-2x"></div>')])).toBe(1);
  });

  it("does not reuse a number still on the page after a rename elsewhere", () => {
    expect(nextFeatureNumber([code('<div class="hero"></div>', ".feature-1 {}")])).toBe(2);
  });
});

describe("an untouched starter is held back (AC-5, PQ-21)", () => {
  const reason = "Not saved yet — add your code to the starter.";
  const held = (b: CodeBlock) => heldBackReason(b);

  it("the starter as inserted is held back, with the note", () => {
    expect(heldBackReason(starterCodeBlock(2))).toBe(reason);
    expect(dropIncompleteOuterBlocks([starterCodeBlock(2)])).toEqual([]);
  });

  it("whitespace alone does not make it written", () => {
    const s = starterCodeBlock(1);
    const fiddled = code(s.html.replace("\n  \n", "\n\n\n"), s.scss.replace(/ /g, ""), `  ${s.js}  `);
    expect(isUntouchedStarter(fiddled)).toBe(true);
    expect(heldBackReason(fiddled)).toBe(reason);
  });

  it("one written character in any buffer saves it", () => {
    const s = starterCodeBlock(1);
    expect(held({ ...s, html: s.html.replace("\n  \n", "\n  Hi\n") })).toBeNull();
    expect(held({ ...s, scss: s.scss.replace("\n  \n", "\n  color: red;\n") })).toBeNull();
    expect(held({ ...s, js: s.js.replace("\n  \n", "\n  block.remove();\n") })).toBeNull();
  });

  it("a renamed class or mixed numbers is written work", () => {
    const s = starterCodeBlock(1);
    expect(held({ ...s, html: s.html.replace("feature-1", "hero-card") })).toBeNull();
    expect(held({ ...starterCodeBlock(2), scss: s.scss })).toBeNull();
  });

  it("an empty Code block still saves, as it always has (only the starter is new)", () => {
    expect(heldBackReason(code())).toBeNull();
  });

  it("a saved block reverted to its starter holds the save rather than deleting it", () => {
    const saved = { ...starterCodeBlock(1), html: '<div class="feature-1">Hi</div>' };
    expect(savedBlockAtRisk([starterCodeBlock(1)], [saved])).toBe(
      "Changes not saved — add your code to the starter.",
    );
  });
});
