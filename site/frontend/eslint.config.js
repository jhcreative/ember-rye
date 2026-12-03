import tsParser from "@typescript-eslint/parser";
import reactHooks from "eslint-plugin-react-hooks";

import requireFetchTimeout from "./eslint-rules/require-fetch-timeout.js";

// BACKLOG-0026 — static analysis for the React tree, and it exists for one rule.
//
// WHY. `MediaSplit.tsx` declared two `useRef`s BELOW an early `return` taken on narrow planes,
// so the narrow branch rendered three hooks where the wide branch rendered five. React reports
// that as minified error #300 and replaces the subtree with an error boundary: on a phone, the
// whole Images tab read "Something went wrong. An unexpected error occurred."
//
// Nothing caught it. Not `tsc` — hook ORDER is not a type. Not the 1,148 unit tests — this tree
// has no jsdom and no component-test tooling, so a component is only reachable through Docker.
// Not review, across every cycle that touched the file. Not even the narrow-viewport gate built
// for exactly that surface, because it measured the crashed page, found no controls, and passed
// on having nothing to measure. It was found by hand, chasing an unrelated CI failure.
//
// `react-hooks/rules-of-hooks` flags that pattern in the editor, before the file is saved.
// It had never run here: `scaffold/` is linted and `templates/backend` gets ruff plus
// mypy --strict, while the largest and least unit-testable tree in the repo had nothing.
//
// DELIBERATELY NARROW. Correctness rules only — no stylistic or formatting rules, because a
// Prettier sweep over ~200 files is a diff that would bury the one rule that matters
// (BACKLOG-0026, "what is NOT in scope"). If a formatting standard is wanted here later, it
// is its own decision and its own commit.
//
// `exhaustive-deps` is a WARNING, not an error. It is genuinely useful and it has genuine false
// positives; making it blocking on day one would earn a wave of `eslint-disable` comments,
// which is worse than not having it. `rules-of-hooks` has no false positives worth the name —
// it is an error, and it is the reason this file exists.
//
// SCOPE is `app/**` only. `e2e/**` is Playwright, where these rules do not apply. Module
// frontends are linted by `npm run lint:modules` (BACKLOG-0244), which copies them into
// `app/modules/<name>/` — the layout they ship in — so this same block covers them there.
//
// `npm run lint` is `--max-warnings 0` (BACKLOG-0232): the warning level above keeps
// false positives from failing the editor, not from reaching a merge. A real false positive
// is suppressed with its reason (`-- why`), which scripts/check-suppressions.py counts.
export default [
  {
    ignores: ["build/**", "node_modules/**", "app/lib/api/types.gen.ts", ".react-router/**"],
  },
  {
    files: ["app/**/*.{ts,tsx}"],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2024,
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      // The rule this file was created for. A hook behind a branch, a loop, or a callback
      // ships a component that renders correctly until the day it takes the other path.
      "react-hooks/rules-of-hooks": "error",
      // Real, noisier, and not worth blocking a merge over on day one.
      "react-hooks/exhaustive-deps": "warn",
    },
  },

  // BACKLOG-0137, and the reason it is a rule rather than an eighth fix. The un-timed server
  // fetch has been found by REVIEW three times — GA-03's CSP middleware, 0108's three
  // root-loader reads, 0137's seven renderer reads — and by a TEST never. Three sightings of
  // one class is where the team's own Rule of Three says to stop fixing instances (John,
  // 2026-09-10).
  //
  // SERVER-SIDE ONLY, and that is the whole scope. A hung fetch in the browser costs one user
  // one feature; a hung fetch in a loader holds every visitor's first paint, for minutes,
  // because undici's socket defaults are measured in minutes. `*.server.ts` is this codebase's
  // own marker for that side of the line.
  //
  // `server.js` gets its own block because it is NOT otherwise linted — the react-hooks scope
  // above is `app/**` by design (it is Express + the SSR entry, where those rules do not
  // apply). This adds exactly one rule to it, not a lint regime.
  //
  // The rule is LOCAL and owns no dependency: ~90 lines we read, in a repo whose convention is
  // that every dependency earns its place. It reports only what it can prove (a missing
  // options object, or an object literal with no `signal`) and stays silent where a signal
  // could be hiding behind a variable or a spread — a rule with false positives collects
  // disables and then stops being read, which is the disease ADR-0071 exists to prevent.
  {
    // BACKLOG-0240 — route modules are server code too: their loaders and actions run in the
    // SSR server, and the public ones (robots, sitemap, both RSS feeds, the tag view, the auth
    // actions, the upload proxy) called `fetch` unbounded, unseen by a rule scoped to
    // *.server.ts. BACKLOG-0257 — the workbench routes are in scope too: their loaders and
    // actions are the same SSR server code, and a hung backend held an editor's save for
    // undici's default (minutes). eslint-rules/fetch-timeout-scope.test.js pins the scope.
    files: ["app/**/*.server.ts", "server.js", "app/routes/**/*.ts", "app/routes/**/*.tsx"],
    ignores: ["app/routes/**/*.test.ts"],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2024,
      sourceType: "module",
    },
    plugins: { local: { rules: { "require-fetch-timeout": requireFetchTimeout } } },
    rules: {
      "local/require-fetch-timeout": "error",
    },
  },
];
