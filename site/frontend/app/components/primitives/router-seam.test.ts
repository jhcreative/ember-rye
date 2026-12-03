// BACKLOG-0483: the router seam. Primitives reach the router through `./router` only, so the same
// files can ship in @tailor/ui (packages/tailor-ui), where `./router` is an injected adapter rather
// than React Router. In this template `./router` re-exports React Router, and nothing changes for a
// client site. A primitive that imports react-router directly would break the package's copy.

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SEAM = /^router\.tsx?$/;
// Any quoted react-router or react-router-dom specifier, subpaths included: a static `from`, a bare
// `import "…"` and a dynamic `import("…")` all carry one.
const ROUTER_IMPORT = /["']react-router(-dom)?(\/[^"']*)?["']/;

describe("router seam (BACKLOG-0483)", () => {
  const sources = readdirSync(HERE).filter((n) => /\.tsx?$/.test(n) && !n.endsWith(".test.ts"));

  it("reads the primitives it guards", () => {
    expect(sources.length).toBeGreaterThan(40);
    expect(sources).toContain("Button.tsx");
    expect(sources).toContain("Tab.tsx");
  });

  it("the pattern catches every import form", () => {
    // Spelled in pieces so this file holds no quoted router specifier of its own.
    const rr = ["react", "router"].join("-");
    for (const form of [
      `import { Link } from "${rr}";`,
      `const m = await import("${rr}");`,
      `import "${rr}";`,
      `import { Link } from '${rr}-dom';`,
      `import { HydratedRouter } from "${rr}/dom";`,
    ]) {
      expect(form).toMatch(ROUTER_IMPORT);
    }
    expect(`import { Link } from "./router";`).not.toMatch(ROUTER_IMPORT);
  });

  it("no primitive imports react-router except the seam", () => {
    const offenders = sources.filter(
      (n) => !SEAM.test(n) && ROUTER_IMPORT.test(readFileSync(`${HERE}${n}`, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("the primitives that route import from ./router", () => {
    for (const n of ["Button.tsx", "Tab.tsx"]) {
      expect(readFileSync(`${HERE}${n}`, "utf8")).toMatch(/from\s+["']\.\/router["']/);
    }
  });
});
