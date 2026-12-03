import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Every route that renders editor or auth chrome must import `workbench.scss`.
 *
 * WHY THIS EXISTS, and it is not bookkeeping. BACKLOG-0113 split the workbench's rules
 * out of `app.scss` — which `root.tsx` imports, so it reached EVERY route — into a sheet
 * each editor route imports for itself. That trade is the whole point (a brochure visitor
 * stops downloading 30 KB of editor CSS), but it introduces a failure mode `app.scss`
 * could not have: a gated route that forgets the import renders unstyled, and NOTHING in
 * Tier 1 notices.
 *
 * It already happened, on the very commit that did the split. `routes.ts` declares TWO
 * separate TOP-LEVEL workbench branches:
 *
 *     route("workbench",       "routes/workbench.tsx",       [...])   // the tabbed config layout
 *     route("workbench/:slug", "routes/workbench.$slug.tsx", [...])   // the page editor
 *
 * The second is NOT a child of the first. The import went on the first only, so the entire
 * page editor and its six tabs lost their stylesheet. Typecheck, eslint, vitest and
 * GUARD-01 were all green — GUARD-01 asks "does this class resolve to a rule SOMEWHERE",
 * and it did, in a sheet that route never loaded. Only the Tier 3 instance e2e caught it,
 * and only via two tests that happen to assert computed CSS: /workbench/home had a 0px
 * admin gutter where /workbench/site had 24px.
 *
 * So this asserts the invariant directly, at Tier 1, where it costs milliseconds.
 */

const APP = join(import.meta.dirname, "..");
const ROUTES_TS = readFileSync(join(APP, "routes.ts"), "utf8");

/** Class names defined ONLY by workbench.scss — the ones a route cannot render unstyled. */
function workbenchOnlyClasses(): Set<string> {
  const cls = (f: string) =>
    new Set([...readFileSync(join(APP, f), "utf8").matchAll(/\.(tlr-[a-z0-9-]+)/g)].map(([, c]) => c));
  const app = cls("app.scss");
  return new Set([...cls("workbench.scss")].filter((c) => !app.has(c)));
}

/** A module's source plus that of every LOCAL module it transitively imports. */
function sourceClosure(entry: string, seen = new Set<string>()): string {
  const file = entry.endsWith(".tsx") || entry.endsWith(".ts") ? entry : `${entry}.tsx`;
  if (seen.has(file)) return "";
  seen.add(file);
  let src: string;
  try {
    src = readFileSync(join(APP, file), "utf8");
  } catch {
    try {
      src = readFileSync(join(APP, file.replace(/\.tsx$/, ".ts")), "utf8");
      seen.add(file.replace(/\.tsx$/, ".ts"));
    } catch {
      return "";
    }
  }
  let out = src;
  const dir = file.split("/").slice(0, -1).join("/");
  // TYPE-ONLY imports are erased at build time and pull in no markup. Following them is a
  // real trap, not a hypothetical: `root.tsx` does
  // `import type { loader as editorSlugLoader } from "./routes/workbench.$slug"`, which
  // would drag the ENTIRE page editor into every public route's closure and make this test
  // demand workbench.scss on `/`, `/:slug` and `/:parent/:child`.
  const runtimeOnly = src.replace(/import\s+type\s+[\s\S]*?from\s+"[^"]+";/g, "");
  for (const [, spec] of runtimeOnly.matchAll(/from\s+"(\.[^"]+)"/g)) {
    if (spec.endsWith(".scss") || spec.endsWith(".css")) continue;
    const parts = [...dir.split("/").filter(Boolean), ...spec.split("/")];
    const norm: string[] = [];
    for (const part of parts) {
      if (part === ".") continue;
      else if (part === "..") norm.pop();
      else norm.push(part);
    }
    out += sourceClosure(norm.join("/"), seen);
  }
  return out;
}

/** Route modules declared in routes.ts, with their declared path. */
function declaredRoutes(): Array<{ path: string; module: string }> {
  return [...ROUTES_TS.matchAll(/route\(\s*"([^"]+)"\s*,\s*"(routes\/[^"]+)"/g)].map(
    ([, path, module]) => ({ path, module }),
  );
}

/**
 * Child routes nested inside a parent's array inherit that parent's imports.
 *
 * Bracket-BALANCED, not a lazy regex to the first `])`. The first cut matched
 * `route("…", "routes/…", [ … ])` non-greedily, which was fine while every parent's array
 * held only leaves. The Site tab became a layout with children of its own (2026-09-18), and
 * a nested `route("site", …, [ … ])` closes with the same `])` the lazy match stops at — so
 * every sibling declared AFTER it (site-feeds, users, tags…) fell out of its parent's array
 * and was demanded to import the sheet itself. Six red tests for a parser, not a stylesheet.
 */
const NESTED_UNDER_A_PARENT = (() => {
  const nested = new Set<string>();
  const opener = /route\(\s*"[^"]+"\s*,\s*"routes\/[^"]+"\s*,\s*\[/g;
  for (const m of ROUTES_TS.matchAll(opener)) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    while (i < ROUTES_TS.length && depth > 0) {
      if (ROUTES_TS[i] === "[") depth += 1;
      else if (ROUTES_TS[i] === "]") depth -= 1;
      i += 1;
    }
    for (const [, mod] of ROUTES_TS.slice(start, i - 1).matchAll(/"(routes\/[^"]+)"/g)) nested.add(mod);
  }
  return nested;
})();

const WORKBENCH_ONLY = workbenchOnlyClasses();

/**
 * Routes that RENDER a workbench-only class — directly or through a component they import —
 * and are not nested under a parent that already imports the sheet.
 *
 * Keyed on what a route actually renders, NOT on its URL prefix. `/ops/design` sits under a
 * gated prefix and renders no `tlr-*` class at all, so requiring the import there would be a
 * rule about paths rather than about need, and the first person it inconvenienced would
 * rightly delete it.
 */
function routesNeedingTheSheet(): string[] {
  const needing: string[] = [];
  for (const { module } of declaredRoutes()) {
    if (NESTED_UNDER_A_PARENT.has(module)) continue;
    // `root.tsx` is the shell every route renders inside, and it DOES emit editor chrome
    // (`.tlr-site-signout`, `.tlr-site-crumb*`, `.tlr-workbench-footer-*`) — but only inside
    // `{editorMode ? ...}`, so those nodes exist solely on routes that load the sheet
    // themselves. Counting it would make every route in the app "need" workbench.scss.
    const src = sourceClosure(module, new Set(["root.tsx"]));
    if (!src.includes("export default")) continue;
    const used = new Set([...src.matchAll(/(tlr-[a-z0-9-]+)/g)].map(([, c]) => c));
    if ([...used].some((c) => WORKBENCH_ONLY.has(c))) needing.push(module);
  }
  return needing;
}

describe("workbench.scss reaches every route that needs it (BACKLOG-0113)", () => {
  const modules = routesNeedingTheSheet();

  it("identifies the workbench-only classes at all — an empty set would pass vacuously", () => {
    expect(WORKBENCH_ONLY.size).toBeGreaterThan(50);
    expect(WORKBENCH_ONLY.has("tlr-admin-table")).toBe(true);
    // Shared with the public renderers, so it must NOT count as workbench-only.
    expect(WORKBENCH_ONLY.has("tlr-slider")).toBe(false);
  });

  it("finds the routes that need it — a zero-length list would pass vacuously", () => {
    expect(modules.length).toBeGreaterThan(2);
    expect(modules).toContain("routes/workbench.tsx");
    // The one that actually broke: a SECOND top-level workbench branch in routes.ts,
    // not nested under the first, so workbench.tsx's import never reached it.
    expect(modules).toContain("routes/workbench.$slug.tsx");
  });

  it.each(modules)("%s imports workbench.scss", (module) => {
    expect(readFileSync(join(APP, module), "utf8")).toContain("workbench.scss");
  });

  it("root.tsx does NOT import it — that would undo the split", () => {
    expect(readFileSync(join(APP, "root.tsx"), "utf8")).not.toContain("workbench.scss");
  });

  it("every route file named in routes.ts exists", () => {
    const declared = [...ROUTES_TS.matchAll(/"(routes\/[^"]+\.tsx)"/g)].map(([, m]) => m);
    const onDisk = new Set(readdirSync(join(APP, "routes")).map((f) => `routes/${f}`));
    expect(declared.filter((m) => !onDisk.has(m))).toEqual([]);
  });
});

// BACKLOG-0450 AC-2 — a not-found under /workbench/* is a Workbench page. Before this, an address
// under /workbench that no Workbench route claimed (`/workbench/<slug>/nonsense`, the
// `.data` URL John landed on) fell through to the site-wide splat (`retired.tsx`). That route
// renders the PUBLIC 404 and never loads this sheet, while root.tsx still drew the Workbench
// header and footer for the URL: the mix John saw, with an unsized Tailor mark filling the
// window. A Workbench splat now claims them, and it is held to the same rule as every route
// above.
describe("a Workbench not-found renders with workbench.scss (BACKLOG-0450 AC-2)", () => {
  const splat = declaredRoutes().find((r) => r.path === "workbench/*");

  it("routes.ts declares a workbench/* splat, outside every other workbench branch", () => {
    expect(splat).toBeDefined();
    expect(NESTED_UNDER_A_PARENT.has(splat!.module)).toBe(false);
  });

  it("the splat renders Workbench chrome, so the rule above demands the sheet of it", () => {
    expect(routesNeedingTheSheet()).toContain(splat!.module);
    expect(readFileSync(join(APP, splat!.module), "utf8")).toContain("workbench.scss");
  });

  it("it says so plainly and links back to the Workbench home", () => {
    const src = readFileSync(join(APP, splat!.module), "utf8");
    expect(src).toContain("export function ErrorBoundary");
    expect(src).toMatch(/to="\/workbench"/);
  });
});
