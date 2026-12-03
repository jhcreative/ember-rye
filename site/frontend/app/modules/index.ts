// Installed-module frontend registry (ADR-0029, MOD-01) — the client-side twin of
// the backend's core/modules.py registry. The scaffold injects, per `--module
// <name>`, a static import into the imports block and a row into the registry block.
// Both are empty in a no-module instance — byte-identical to the template baseline
// (the "no cruft" invariant), so `moduleRegistry` is `{}` and a module page falls
// through to "not installed".
//
// Static import (NOT React.lazy): a vendored module is always bundled when
// installed, and a lazy Suspense boundary does not hydrate cleanly under SSR — see
// types.ts. Two generated blocks because a TS import must be top-level, outside the
// object literal.
import type { ModuleRegistry } from "./types";
// --- BEGIN generated module imports (scaffold-owned; do not hand-edit) ---
import { blogModule } from "./blog";
import { ecomModule } from "./ecom";
import { emailModule } from "./email";
import { providersModule } from "./providers";
// --- END generated module imports ---

export const moduleRegistry: ModuleRegistry = {
  // --- BEGIN generated module registry (scaffold-owned; do not hand-edit) ---
  blog: blogModule,
  ecom: ecomModule,
  email: emailModule,
  providers: providersModule,
  // --- END generated module registry ---
};
