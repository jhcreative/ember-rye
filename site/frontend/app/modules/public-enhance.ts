// Installed-module PUBLIC enhancers (ADR-0093 / PERF-04) — the React-free twin of `index.ts`.
//
// `index.ts` is the registry: every installed module's whole frontend, admin surfaces and
// React components included, statically imported so a module page resolves during SSR
// (ADR-0029). The public bootstrap (`lib/public-enhance.ts`) runs on brochure documents that
// load NO React, so it cannot import that registry — it would put React back on every
// brochure page through the back door (BACKLOG-0132's exact shape). It imports THIS list
// instead: one `pageEnhance` gate per module, from a file that imports nothing but the
// module's own plain-DOM enhancer. `index.ts` re-exports the same function into the
// registry, so the hydrated path and the script path call one implementation.
//
// The scaffold injects, per `--module <name>` that ships a `public-enhance.ts`, an import
// into the imports block and a row into the list. Both are empty in a no-module instance —
// byte-identical to the template baseline, so `modulePageEnhancers` is `[]`.
import type { ModulePageEnhance } from "./types";

// --- BEGIN generated module public-enhance imports (scaffold-owned; do not hand-edit) ---
import { blogPageEnhance } from "./blog/public-enhance";
import { ecomPageEnhance } from "./ecom/public-enhance";
// --- END generated module public-enhance imports ---

export const modulePageEnhancers: ReadonlyArray<{ key: string; pageEnhance: ModulePageEnhance }> = [
  // --- BEGIN generated module public-enhance list (scaffold-owned; do not hand-edit) ---
  { key: "blog", pageEnhance: blogPageEnhance },
  { key: "ecom", pageEnhance: ecomPageEnhance },
  // --- END generated module public-enhance list ---
];
