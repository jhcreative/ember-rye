import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// BACKLOG-0214 — WORKBENCH CODE MUST NEVER BE IN THE ROOT ROUTE'S STATIC IMPORT GRAPH.
//
// THE MECHANISM THIS PINS (Jen · Nathan, 2026-10-01). rockstarblends.com's home page measured
// LCP 3.0 s on v0.9.99 against a 2.5 s budget. Its LCP element is a 51 KB product image that is
// discoverable, eager and fetchpriority=high — the image was never the problem. Lighthouse's
// simulated LCP is the finish time of EVERY non-offscreen request that ended before the observed
// paint, replayed over a 1.6 Mbps / 150 ms link; the image waits behind whatever else the
// document asked for. v0.9.99 (0283a) imported `PageSettingsLink` into root.tsx for the editor's
// crumb, and `components/PageSettingsPanel` statically imports `routes/workbench.$slug.content`
// — the page-settings FORM. root.tsx is in every document, so every public page then shipped
// 18 Workbench JS chunks as modulepreloads (Table, ImagePicker, Select, Date, SidePanel,
// useForm, page-tree, AdminSurface …) and 15 extra render-blocking stylesheets (19 in all, from
// 5). Re-simulating the SAME three production traces with just those 33 requests removed:
// LCP 3,026 → 2,505 ms, FCP 2,426 → 1,863 ms (medians). That is the regression. C10 (0299)
// moved the link out of root.tsx and the lane build is clean — but nothing said it had to stay
// that way, and BACKLOG-0129 records the same class of leak (all 57 primitives in every public
// page) once before. This test is the "had to".
//
// THE RULE. Walk root.tsx's STATIC value-import closure (plus every vendored module's public
// `index.ts`, which the scaffold injects into app/modules/index.ts — also root's graph). It must
// not reach a Workbench route module. `import type` is erased and does not count; a dynamic
// `import()` / React.lazy is a separate chunk fetched on demand and does not count. Everything
// else lands in the initial bundle or its modulepreloads, i.e. in every visitor's download.

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, "..");
const repoModules = resolve(appDir, "..", "..", "..", "modules");

/** A Workbench route module — the thing a public document must never statically import. */
const isWorkbenchRoute = (file: string) =>
  /[/\\]app[/\\]routes[/\\]workbench[.$\w-]*\.tsx?$/.test(file);

const EXTS = [".ts", ".tsx", "/index.ts", "/index.tsx"];

function resolveFile(base: string): string | null {
  if (/\.(tsx?)$/.test(base) && existsSync(base)) return base;
  for (const ext of EXTS) if (existsSync(base + ext)) return base + ext;
  return null;
}

// A module's frontend lives in the repo at modules/<name>/frontend-react/ but runs vendored at
// app/modules/<name>/ — resolve its imports where it RUNS (the same move vitest.config's alias
// makes), then map the result back to the file on disk.
function vendoredPath(file: string): string {
  const rel = relative(repoModules, file);
  if (rel.startsWith("..")) return file;
  const [name, , ...rest] = rel.split(/[/\\]/);
  return join(appDir, "modules", name, ...rest);
}
function onDisk(vendored: string): string {
  const rel = relative(join(appDir, "modules"), vendored);
  if (rel.startsWith("..")) return vendored;
  const [name, ...rest] = rel.split(/[/\\]/);
  const repo = join(repoModules, name, "frontend-react", ...rest);
  return existsSync(repo) || resolveFile(repo) ? repo : vendored;
}

/** Relative specifiers this file imports AS VALUES (type-only imports are erased). */
export function valueImports(source: string, fileName = "x.tsx"): string[] {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const out: string[] = [];
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st)) {
      if (st.importClause?.isTypeOnly) continue;
      out.push((st.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier) {
      if (st.isTypeOnly) continue;
      out.push((st.moduleSpecifier as ts.StringLiteral).text);
    }
  }
  return out.filter((s) => s.startsWith("."));
}

/** The static closure from `entries`, each reached file mapped to the chain that reached it. */
function closure(entries: string[]): Map<string, string[]> {
  const seen = new Map<string, string[]>();
  const queue: Array<[string, string[]]> = entries.map((e) => [e, [e]]);
  while (queue.length) {
    const [file, chain] = queue.shift()!;
    if (seen.has(file)) continue;
    seen.set(file, chain);
    const from = dirname(vendoredPath(file));
    for (const spec of valueImports(readFileSync(file, "utf8"), file)) {
      const target =
        resolveFile(resolve(from, spec)) ??
        resolveFile(onDisk(resolve(from, spec)));
      if (!target) continue; // a stylesheet, an asset, or a generated file — not code we walk
      const real = onDisk(target);
      queue.push([existsSync(real) ? real : target, [...chain, real]]);
    }
  }
  return seen;
}

const moduleEntries = existsSync(repoModules)
  ? readdirSync(repoModules)
      .map((m) => join(repoModules, m, "frontend-react", "index.ts"))
      .filter((f) => existsSync(f))
  : [];

const short = (f: string) => relative(resolve(appDir, "..", "..", ".."), f);

describe("BACKLOG-0214 — the public document's static graph carries no Workbench route", () => {
  it("root.tsx and every vendored module's public index reach no app/routes/workbench* module", () => {
    const reached = closure([join(appDir, "root.tsx"), ...moduleEntries]);
    // The walk must actually walk: a resolver that silently stopped following imports would
    // report "no Workbench code" about a graph of one file.
    expect(reached.size).toBeGreaterThan(40);
    expect(
      [...reached.keys()].some((f) => f.endsWith("components/SiteNav.tsx")),
    ).toBe(true);
    expect(moduleEntries.length).toBeGreaterThan(0);

    const leaks = [...reached.entries()]
      .filter(([f]) => isWorkbenchRoute(f))
      .map(([, chain]) => chain.map(short).join(" → "));
    expect(leaks).toEqual([]);
  });

  it("the walk sees through a component to the route behind it (the v0.9.99 shape)", () => {
    // The import that shipped in v0.9.99: root → PageSettingsPanel → workbench.$slug.content.
    const reached = closure([
      join(appDir, "components", "PageSettingsPanel.tsx"),
    ]);
    expect([...reached.keys()].filter(isWorkbenchRoute).map(short)).toContain(
      "templates/frontend-react/app/routes/workbench.$slug.content.tsx",
    );
  });

  it("type-only imports are erased and do not count; value and re-exports do", () => {
    const src = [
      `import type { loader } from "./routes/workbench.$slug";`,
      `import { type A, b } from "./a";`,
      `import "./side-effect";`,
      `export { c } from "./c";`,
      `export type { D } from "./d";`,
      `const lazy = () => import("./lazy");`,
    ].join("\n");
    expect(valueImports(src)).toEqual(["./a", "./side-effect", "./c"]);
  });
});
