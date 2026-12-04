// The PQ-34 lint's own tests (BACKLOG-0473 AC-2): a seeded file fails and its clean twin passes, and a comment, a
// docstring or a test name is never read as UI. A check nobody tested can be narrowed to nothing and keep saying "clean".

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scanPython, scanTs } from "./check-ui-dashes.mjs";

const EM = "—";
const EN = "–";

describe("scanTs: the strings a visitor reads", () => {
  it("finds a dash in a string literal, a template literal and JSX text, each at its own line", () => {
    const seeded = [
      `const a = "Not saved ${EM} try again.";`,
      "const b = `Your order is in " + EM + " ${total}, order ${n}.`;",
      `const c = <p>Ages 9${EN}12</p>;`,
      `const d = <img alt="A band ${EM} live" />;`,
    ].join("\n");
    expect(scanTs(seeded, "seeded.tsx").map((h) => h.line)).toEqual([
      1, 2, 3, 4,
    ]);
  });

  it("passes the clean twin", () => {
    const clean = [
      `const a = "Not saved: try again.";`,
      "const b = `Your order is in: ${total}, order ${n}.`;",
      `const c = <p>Ages 9 to 12</p>;`,
      `const d = <img alt="A band, live" />;`,
    ].join("\n");
    expect(scanTs(clean, "clean.tsx")).toEqual([]);
  });

  it("never reads a comment, a console argument, an import or a literal type", () => {
    const quiet = [
      `// a line comment ${EM} not UI`,
      `/* a block comment ${EM} not UI */`,
      `const x = <div>{/* a JSX comment ${EM} not UI */}</div>;`,
      `import y from "./odd${EM}name";`,
      `type Z = "a${EM}b";`,
      `console.warn("a developer reads this ${EM} not a visitor");`,
    ].join("\n");
    expect(scanTs(quiet, "quiet.tsx")).toEqual([]);
  });

  it("lets the lone no-value mark through, but not a dash beside words", () => {
    expect(
      scanTs(`const a = <td>${EM}</td>; const b = "${EN}";`, "mark.tsx"),
    ).toEqual([]);
    expect(scanTs(`const a = <td>\n  ${EM}\n</td>;`, "mark.tsx")).toEqual([]);
    expect(scanTs(`const a = <td>${EM} none</td>;`, "mark.tsx")).toHaveLength(
      1,
    );
    // A dash between two values is a separator, not the mark, spaced or not.
    expect(scanTs("const r = `${a}" + EN + "${b}`;", "sep.ts")).toHaveLength(1);
    expect(scanTs(`const a = <>{" ${EM} "}</>;`, "sep.tsx")).toHaveLength(1);
    expect(scanTs(`const a = <li>{p.label} ${EM} {p.count}</li>;`, "sep.tsx")).toHaveLength(1);
  });

  it("keeps a dash only under a marker that gives its reason", () => {
    expect(
      scanTs(
        `// ui-dash-ok: the client's own words (PP-11)\nconst q = "Rock ${EM} roll";`,
        "q.tsx",
      ),
    ).toEqual([]);
    expect(
      scanTs(`const q = "Rock ${EM} roll"; // ui-dash-ok:`, "q.tsx"),
    ).toHaveLength(1);
  });
});

describe("scanPython: the seed content", () => {
  it("finds a dash in a string a page renders, never in a comment or a docstring", () => {
    const dir = mkdtempSync(join(tmpdir(), "ui-dashes-"));
    const seeded = join(dir, "seeded.py");
    writeFileSync(
      seeded,
      [
        `"""The seed ${EM} a module docstring."""`,
        `# a comment ${EM} not UI`,
        "def f():",
        `    """A docstring ${EM} not UI."""`,
        `    return {"title": "Hours ${EN} Mon to Fri"}`,
        "",
      ].join("\n"),
    );
    const clean = join(dir, "clean.py");
    writeFileSync(
      clean,
      `PAGE = {"title": "Hours: Mon to Fri"}  # a comment ${EM} not UI\n`,
    );
    expect(scanPython([seeded]).map((h) => h.line)).toEqual([5]);
    expect(scanPython([clean])).toEqual([]);
  });
});
