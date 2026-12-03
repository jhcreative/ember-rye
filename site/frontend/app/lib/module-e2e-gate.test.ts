// BACKLOG-0457 AC-1 — every module e2e spec the instance vendors runs in the Tier 3 run, or is a
// NAMED exception (PP-10), never silently absent.
//
// Tier 3 runs Playwright from the INSTANCE's `frontend/` (docs/runbooks/local-gate.md), where the
// scaffold has copied each installed module's `frontend-react/e2e/*.ts` flat into `e2e/` beside
// the core specs (scaffold/lib/module-install.js). Three things make that true, and each is checked
// here at Tier 1, from the repo tree:
//
//   1. A module file never shares a name with a core e2e file or another module's: the copy is flat,
//      so a collision would silently overwrite one of them.
//   2. Every relative import a module spec makes (`./admin-state`, `./role-state`, `./png`) names a
//      file that exists in the merged e2e/ — its own module's e2e/ or the core one.
//   3. Every module `*.spec.ts` is collected by a project of the DEFAULT run (playwright.config.ts
//      with no opt-in env), or is one of the named opt-in kinds: `*.roles.spec.ts` (E2E_ROLES=1) and
//      `*.ledger-data` / `*.shop-data` (E2E_ACCESS_LOG). A spec no project collects would be
//      vendored and never run, which is how three blog specs rotted unseen.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CORE_E2E = join(ROOT, "e2e");
const MODULES = join(ROOT, "../../modules");

/** The opt-in kinds, each defined only under its env var, so absent from the default run by design. */
const NAMED_OPT_IN = [
  { kind: "role suite (E2E_ROLES=1)", match: /\.roles\.spec\.ts$/ },
  { kind: "seeded data (E2E_ACCESS_LOG)", match: /\.(ledger|shop)-data\.spec\.ts$/ },
] as const;

const moduleE2e = readdirSync(MODULES)
  .map((name) => ({ name, dir: join(MODULES, name, "frontend-react", "e2e") }))
  .filter((m) => existsSync(m.dir))
  .flatMap((m) =>
    readdirSync(m.dir)
      .filter((f) => f.endsWith(".ts"))
      .map((file) => ({ module: m.name, dir: m.dir, file })),
  );
const coreE2e = new Set(readdirSync(CORE_E2E).filter((f) => f.endsWith(".ts")));

type Project = { name: string; testMatch?: RegExp | RegExp[]; testIgnore?: RegExp | RegExp[] };
const asList = (v: RegExp | RegExp[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const DEFAULT_TEST_MATCH = /\.(spec|test)\.[cm]?[jt]sx?$/;

async function defaultProjects(): Promise<Project[]> {
  for (const v of ["E2E_ROLES", "E2E_ACCESS_LOG", "E2E_VIEWPORT"]) delete process.env[v];
  const config = (await import("../../playwright.config")).default as { projects: Project[] };
  return config.projects;
}

describe("module e2e specs run in the Tier 3 run (BACKLOG-0457 AC-1)", () => {
  it("there are module specs to check at all — an empty set would pass vacuously", () => {
    expect(moduleE2e.filter((f) => f.file.endsWith(".spec.ts")).length).toBeGreaterThan(3);
  });

  it("no module e2e file collides with a core one or another module's (the copy is flat)", () => {
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const { module, file } of moduleE2e) {
      if (coreE2e.has(file)) clashes.push(`${module}/${file} overwrites core e2e/${file}`);
      const other = seen.get(file);
      if (other) clashes.push(`${module}/${file} collides with ${other}/${file}`);
      seen.set(file, module);
    }
    expect(clashes).toStrictEqual([]);
  });

  it("every relative import in a module e2e file resolves in the merged e2e/", () => {
    const missing: string[] = [];
    for (const { module, dir, file } of moduleE2e) {
      const src = readFileSync(join(dir, file), "utf8");
      // Either quote: a module spec written with single quotes is checked the same.
      for (const [, spec] of src.matchAll(/from\s+["']\.\/([^"']+)["']/g)) {
        const target = spec.endsWith(".ts") ? spec : `${spec}.ts`;
        if (!existsSync(join(dir, target)) && !coreE2e.has(target))
          missing.push(`${module}/${file} imports ./${spec}`);
      }
    }
    expect(missing).toStrictEqual([]);
  });

  it("every module spec is collected by a default project, or is a named opt-in", async () => {
    const projects = await defaultProjects();
    const unrun: string[] = [];
    for (const { module, file } of moduleE2e.filter((f) => f.file.endsWith(".spec.ts"))) {
      if (NAMED_OPT_IN.some((o) => o.match.test(file))) continue;
      const collected = projects.some((p) => {
        const match = asList(p.testMatch);
        const hit = match.length ? match.some((r) => r.test(file)) : DEFAULT_TEST_MATCH.test(file);
        return hit && !asList(p.testIgnore).some((r) => r.test(file));
      });
      if (!collected) unrun.push(`${module}/${file}`);
    }
    expect(unrun).toStrictEqual([]);
  });

  it("the role suites stay opt-in: no default project collects a *.roles.spec.ts", async () => {
    const projects = await defaultProjects();
    const roleSpecs = moduleE2e.filter((f) => /\.roles\.spec\.ts$/.test(f.file));
    expect(roleSpecs.length).toBeGreaterThan(0);
    for (const { file } of roleSpecs) {
      const collected = projects.some((p) => {
        const match = asList(p.testMatch);
        const hit = match.length ? match.some((r) => r.test(file)) : DEFAULT_TEST_MATCH.test(file);
        return hit && !asList(p.testIgnore).some((r) => r.test(file));
      });
      expect(collected, file).toBe(false);
    }
  });
});
