#!/usr/bin/env node
// Chunk budgets (Cesar, BACKLOG-0265 contract §5.1, C-16) — the gate PQ-3 never had.
//
// WHY HAND-ROLLED. The CI plan named bundlewatch; it was never wired, and a package to gzip a
// few files and read one JSON manifest is a dependency that does not earn its place. This is
// node:zlib + node:fs over `build/client/assets`, resolved BY ROUTE ID through React Router's
// own client manifest, so a renamed hash or a new split chunk is still attributed to its route.
//
// WHAT IS COUNTED AGAINST A BUDGETED ROUTE
//   · its route module, and every chunk it imports that no other route and not the initial
//     bundle imports (those exist only because of this route);
//   · a chunk shared ONLY among budgeted routes counts too once it passes `newSharedChunkMaxGz`
//     ("any new shared chunk ≤ 2 KB, or it counts against the route");
//   · chunks already paid for (the initial bundle, or imported by any other route) are exempt.
// CSS: PER ROUTE. Each budgeted route's stylesheets that nothing else pays for, against the
// route's own `cssMaxGz` (or the file-level `cssMaxGz` when a route names none). A sheet shared
// by two budgeted routes counts against both. Why per route (Cesar, 2026-09-28, S5): a reader
// who opens the Traffic tab never downloads the statement's print and stamp sheet, so a summed
// number charged every visit for CSS only one route loads. The per-route numbers are no higher
// than the summed one was.
// INITIAL BUNDLE: entry + root JS against `initialMaxGz` (the platform spec's 200 KB), AND no
// chunk owned by a budgeted route may appear in it — that is the "+0 bytes" rule, enforced by
// structure rather than by a byte count that every unrelated change would move.
//
// A budgeted route missing from the build FAILS, unless the budget file marks it `pending`
// (a route a later slice adds): a typo in a route id must never read as a pass.
//
//   node scripts/check-chunk-budgets.mjs [--build build/client] [--budgets chunk-budgets.json]

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const clean = (p) => p.replace(/#$/, "");

/** Pure core: manifest + a size function + budgets → report lines and failures. */
export function evaluateBudgets({ manifest, sizeOf, budgets }) {
  const lines = [];
  const failures = [];
  const routes = manifest.routes;
  const budgeted = new Set(Object.keys(budgets.routes));
  const root = routes.root;

  const initialJs = new Set([
    manifest.entry.module,
    ...manifest.entry.imports,
    root.module,
    ...(root.imports ?? []),
  ]);
  const initialCss = new Set([...(manifest.entry.css ?? []), ...(root.css ?? [])].map(clean));
  const jsOf = (r) => [r.module, ...(r.imports ?? [])].filter(Boolean);
  const cssOf = (r) => (r.css ?? []).map(clean);

  // Who else pays for a chunk: the initial bundle, or any route that is not budgeted.
  const paidJs = new Set(initialJs);
  const paidCss = new Set(initialCss);
  for (const [id, r] of Object.entries(routes)) {
    if (budgeted.has(id) || id === "root") continue;
    jsOf(r).forEach((c) => paidJs.add(c));
    cssOf(r).forEach((c) => paidCss.add(c));
  }
  const budgetedUsers = (chunk) =>
    [...budgeted].filter((id) => routes[id] && jsOf(routes[id]).includes(chunk));

  const initialGz = [...initialJs].reduce((a, c) => a + sizeOf(c), 0);
  lines.push(`initial bundle (entry + root JS): ${kb(initialGz)} gz / ${kb(budgets.initialMaxGz)}`);
  if (initialGz > budgets.initialMaxGz)
    failures.push(`initial bundle ${kb(initialGz)} > ${kb(budgets.initialMaxGz)}`);

  const ownedCss = new Set();
  for (const [id, b] of Object.entries(budgets.routes)) {
    const cssMax = b.cssMaxGz ?? budgets.cssMaxGz;
    const r = routes[id];
    if (!r) {
      if (b.pending) lines.push(`${id}: not built yet (${b.pending})`);
      else failures.push(`${id}: no such route in the build — a budget that measures nothing`);
      continue;
    }
    let total = 0;
    const parts = [];
    for (const chunk of jsOf(r)) {
      if (paidJs.has(chunk)) continue;
      const size = sizeOf(chunk);
      const shared = budgetedUsers(chunk).length > 1;
      if (shared && size <= budgets.newSharedChunkMaxGz) continue;
      total += size;
      parts.push(`${chunk.split("/").pop()} ${kb(size)}`);
    }
    const routeCss = cssOf(r).filter((c) => !paidCss.has(c));
    routeCss.forEach((c) => ownedCss.add(c));
    const cssGz = routeCss.reduce((a, c) => a + sizeOf(c), 0);
    lines.push(`${id}: ${kb(total)} gz / ${kb(b.jsMaxGz)}  [${parts.join(", ")}]`);
    lines.push(
      `${id} CSS: ${kb(cssGz)} gz / ${kb(cssMax)}  [${routeCss.map((c) => c.split("/").pop()).join(", ")}]`,
    );
    if (cssGz > cssMax) failures.push(`${id}: route CSS ${kb(cssGz)} > ${kb(cssMax)}`);
    if (parts.length === 0) failures.push(`${id}: counted zero chunks — the walk found nothing to measure`);
    if (total > b.jsMaxGz) failures.push(`${id}: ${kb(total)} > ${kb(b.jsMaxGz)}`);
    for (const chunk of jsOf(r)) {
      if (initialJs.has(chunk) && chunk === r.module)
        failures.push(`${id}: its module is in the initial bundle`);
    }
  }

  for (const c of ownedCss)
    if (initialCss.has(c)) failures.push(`${c} is route CSS inside the initial bundle`);

  return { lines, failures };
}

/** Read `window.__reactRouterManifest={…};` from build/client/assets/manifest-*.js. */
export function readManifest(assetsDir) {
  const file = readdirSync(assetsDir).find((n) => /^manifest-[\w-]+\.js$/.test(n));
  if (!file) throw new Error(`no manifest-*.js in ${assetsDir} — run \`npm run build\` first`);
  const src = readFileSync(join(assetsDir, file), "utf8");
  const m = src.match(/^window\.__reactRouterManifest=([\s\S]*?);?\s*$/);
  if (!m) throw new Error(`${file} is not the React Router client manifest shape`);
  return JSON.parse(m[1]);
}

function main(argv) {
  const here = dirname(fileURLToPath(import.meta.url));
  const arg = (name, dflt) => {
    const i = argv.indexOf(name);
    return i === -1 ? dflt : argv[i + 1];
  };
  const buildDir = resolve(arg("--build", join(here, "..", "build", "client")));
  const budgets = JSON.parse(
    readFileSync(resolve(arg("--budgets", join(here, "..", "chunk-budgets.json"))), "utf8"),
  );
  const manifest = readManifest(join(buildDir, "assets"));
  const sizeOf = (p) => gzipSync(readFileSync(join(buildDir, clean(p).replace(/^\//, "")))).length;
  const { lines, failures } = evaluateBudgets({ manifest, sizeOf, budgets });
  for (const l of lines) console.log(`  ${l}`);
  if (failures.length) {
    for (const f of failures) console.error(`  OVER BUDGET: ${f}`);
    console.error(`chunk-budget: ${failures.length} failure(s)`);
    return 1;
  }
  console.log("chunk-budget: every budget holds");
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
