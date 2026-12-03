import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Standalone vitest config (does NOT load the React Router vite plugin) so unit
// tests for pure lib modules run in a plain node environment without the SSR
// build machinery. Component/route tests, if added later, would want jsdom +
// the RR test helpers; the feed-template / feed-jsonld logic under test here is
// framework-free string/JSON work, so node is correct and fast.
export default defineConfig({
  // The automatic JSX runtime for every file, as tsconfig.json gives the app. A module's .tsx lives
  // outside this tsconfig's reach (modules/<name>/frontend-react/), so esbuild fell back to the
  // classic transform there and a rendered module component threw "React is not defined".
  esbuild: { jsx: "automatic" },
  resolve: {
    // A MODULE'S IMPORT OF CORE LIB, resolved for the repo tree (John, 2026-08-03).
    //
    // The scaffold VENDORS a module's frontend into `app/modules/<name>/`, so a module
    // file that writes `../../lib/media-url` lands on `app/lib/media-url` — correct in
    // every generated instance, which is the only place that code ever runs. Vitest
    // instead loads those files where they LIVE (`modules/<name>/frontend-react/`),
    // where the same specifier points at a `modules/lib/` that does not exist.
    //
    // This config's own note used to read "those files are self-contained (no core
    // import), so they run standalone in node". That invariant is gone: `blog/index.ts`
    // and `ecom/cart-enhance.ts` had already taken core imports, and they went unnoticed
    // only because no test imported them. `sellable-body.test.ts` is the first that does,
    // and it failed in CI while passing locally — locally I ran the SCAFFOLDED instance,
    // where the vendored path resolves and the bug cannot appear.
    //
    // So the alias teaches the repo tree what the scaffold already knows, rather than
    // banning core imports from module code (they are legitimate — `croppedSrc` is core's
    // one safe way to build a media URL, and the alternative is a module hand-rolling it).
    //
    // NOT a collision risk with the template's own files: every `app/` file using this
    // specifier sits at `app/components/<x>/`, where `../../lib/` ALREADY means `app/lib/`.
    // The rewrite gives them the identical path, so it is a no-op for them.
    // A module's React (and the router) resolves to the template's one copy: a module frontend
    // lives in modules/<name>/frontend-react/, which has no node_modules of its own, so a module
    // test that renders a component found no React at all (BACKLOG-0563's directory test).
    dedupe: ["react", "react-dom", "react-router"],
    alias: [
      {
        find: /^\.\.\/\.\.\/lib\//,
        replacement: fileURLToPath(new URL("./app/lib/", import.meta.url)),
      },
      // The same for core's components (a module's `../../components/primitives/…`), on the same
      // no-op argument: inside app/, that specifier already means app/components/.
      {
        find: /^\.\.\/\.\.\/components\//,
        replacement: fileURLToPath(new URL("./app/components/", import.meta.url)),
      },
    ],
  },
  test: {
    environment: "node",
    // app/** — the template's own lib tests. modules/** — the vendored module
    // frontends' pure-logic tests. Path reaches up out of the template root to the
    // repo modules dir; the alias above makes their core imports resolve there.
    // app/** — the template's own lib tests. modules/** — the vendored module frontends'
    // pure-logic tests. eslint-rules/** — the local lint rules' own RuleTester suites
    // (BACKLOG-0137): a check nobody tested can be narrowed to nothing by a later edit and
    // keep reporting zero, which reads exactly like success.
    include: [
      "app/**/*.test.ts",
      "../../modules/**/frontend-react/**/*.test.ts",
      "eslint-rules/**/*.test.js",
      // BACKLOG-0265 (C-16) — the chunk-budget gate's own tests: a gate that is never tested
      // can be narrowed to measuring nothing and keep saying "holds".
      "scripts/**/*.test.mjs",
    ],
  },
});
