import { defineConfig } from "vite";

// The PUBLIC BOOTSTRAP build (ADR-0093 / PERF-04) — a second, deliberately separate Vite build
// for `app/lib/public-enhance.entry.ts`, the script a brochure document loads in place of
// React (docs/architecture/public-enhancer-bootstrap-contract.md, clause 1).
//
// SEPARATE BY CONSTRUCTION, not by discipline: this config does not load the React Router
// plugin, so the graph it builds cannot reach the router, React, or the route modules — and a
// future import that tried to drag them in would show up as bytes in this manifest, where
// `scaffold/tests/public-enhance-weight.test.js` reads them and fails the gate (clause 7).
//
// Output lands beside React Router's client assets (`build/client/assets/`, hashed, immutable,
// precompressed by the same `scripts/precompress.mjs` pass) with its OWN manifest, which
// `server.js` reads once at boot to learn the entry's hashed URL. `emptyOutDir: false` because
// the React Router build already wrote there and runs first (`npm run build`).
export default defineConfig({
  build: {
    outDir: "build/client",
    emptyOutDir: false,
    manifest: ".vite/public-enhance.json",
    // BACKLOG-0214 — per-chunk CSS. The side-panel enhancer (lib/side-panel-enhance.ts) imports the
    // SidePanel/Button CSS modules; split, Vite's dynamic-import preload links that sheet only on a
    // page that loads the chunk. Merged (false), nothing would ever link it on a brochure page.
    cssCodeSplit: true,
    rollupOptions: {
      input: "app/lib/public-enhance.entry.ts",
      output: {
        entryFileNames: "assets/public-enhance-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});
