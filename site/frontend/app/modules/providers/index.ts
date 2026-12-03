// Providers module frontend entry (MOD-01, ADR-0029). The scaffold injects a static
// import of this `providersModule` into the core app/modules/index.ts registry.
// `Component` is the public search surface; `Editor` is the author CRUD surface
// mounted in the page editor's "Providers" tab for a module page.
import { lazy } from "react";
import type { ModuleEntry } from "../types";
import { ProviderSearch } from "./ProviderSearch";
// BACKLOG-0132 — `Editor` is the module's ADMIN surface and renders only inside a workbench
// route, so it is LAZY: this entry is imported by core's registry, which every route imports
// and which is a `manualChunks` branch, so a static import would put ProviderAdmin (31 KB of
// source) in the chunk every public page downloads. `Component` (ProviderSearch) stays static
// — it IS the public surface and the registry must resolve it synchronously during SSR.
const ProviderAdmin = lazy(() =>
  import("./ProviderAdmin").then((m) => ({ default: m.ProviderAdmin })),
);

/**
 * MOD-11 AC-06 — the module's client half for a Providers-typed feed card's info-click
 * sidepanel, ANY page, ANY placement (core's `openRecordFeedCard` emits the trigger; this
 * module owns what happens when it's clicked — see `provider-feed-panel-enhance.ts`'s header
 * for the full contract).
 *
 * AN ISLAND, NOT A PLAIN-DOM ENHANCER (ADR-0093 / PERF-04): the panel is a real React
 * `<dialog>` component, so this is `islandEnhance` with a `hydrationMarker`, and a public page
 * carrying the trigger hydrates — exactly as a page placing an ALT-03 primitive does. Every
 * other public page ships zero React. Marker-gated on the exact trigger `openRecordFeedCard`
 * emits, hardcoded here rather than imported from the enhancer (see that file's comment).
 */
function providersIslandEnhance(root: Document) {
  if (root.querySelector("[data-tlr-provider-panel]") === null) return;
  return import("./provider-feed-panel-enhance").then((m) => {
    m.enhanceProviderFeedPanels(root);
  });
}

export const providersModule: ModuleEntry = {
  Component: ProviderSearch,
  Editor: ProviderAdmin,
  hydrationMarker: "data-tlr-provider-panel",
  islandEnhance: providersIslandEnhance,
  adminLabel: "Providers",
  // The directory is a GRID, not prose, so it asks for a wider content column than the
  // shared content cap ($tlr-content-max, 1100px). 1680 is derived, not chosen: three cards of 539px
  // (200px portrait + 24px gutter + a 315px ≈ 42-character text column) plus two 32px
  // gaps. Wider would push past the point where a 1920 monitor keeps visible air either
  // side; narrower and the three-across row cannot be left/right at all.
  pageWidth: 1680,
  // Read-only identity shown on the module page's Page tab (mirrors module.json).
  title: "Providers Directory",
  summary:
    "A searchable directory of providers by service and region. Visitors filter it; " +
    "you maintain the listings from the Providers tab.",
};
