import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

// No Tailwind: Tailor frontends are hand-rolled SCSS on the shared _theme.scss
// token set (BP-3, javascript-typescript skill, ADR-0006). The scaffold's
// create-react-router origin shipped Tailwind; it was deliberately removed.
export default defineConfig({
  plugins: [reactRouter()],
  build: {
    // SPLIT AGAIN — 2026-08-11, on the revisit condition the previous decision named.
    //
    // What it said, and it was right at the time: ONE stylesheet, not four. Vite splits CSS
    // per route by default; every chunk is a SEPARATE render-blocking request, and Lighthouse
    // measured 4 files costing 2,410 ms with ~1,530 ms recoverable — almost entirely round
    // trips, not bytes, because the whole sheet was ~29 KiB and the largest chunk 13.4 KiB.
    // It ended: "would need revisiting only if the stylesheet grew by an order of magnitude."
    //
    // IT DID. The sheet is now 268,231 B raw — 9.2x — and the composition is the reason:
    //
    //     editor-vendor CSS (Monaco + its widgets)   74,442 B   27.6% of the sheet
    //
    // A brochure-site visitor who will never open the workbench was downloading the code
    // editor's stylesheet, render-blocking, on every page. That is not a bytes-vs-round-trips
    // trade any more; it is 74 KB that should never have been on a public page at all.
    //
    // Measured on bih-10 /mental-health, the same page both ways:
    //
    //     bundled   1 blocking sheet    36,319 B brotli   268,231 raw
    //     split     4 blocking sheets   25,642 B brotli   157,004 raw   (-29.4%)
    //
    // Monaco moves to `editor-*.css`, referenced by the lazily-imported `CodeEditor-*.js`
    // chunk, so it loads when the editor does and never before. Verified in the build, not
    // assumed: the chunk names the stylesheet.
    //
    // WHAT IS NOT MEASURED, stated plainly because it is the axis the ORIGINAL decision was
    // made on: the cost of 4 blocking requests instead of 1 on a slow connection. Local is
    // HTTP/1.1 with no latency, so a local timing comparison would flatter this change and
    // prove nothing. Production is HTTPS/h2, where same-origin requests multiplex and the
    // round-trip penalty is far smaller than it was when the 2,410 ms was recorded — but
    // that is an argument, not a measurement. A throttled Lighthouse run on a deployed
    // instance is what settles it, and it is owed.
    cssCodeSplit: true,

    // IT WAS OWED, AND IT CAME IN (John, 2026-09-02 — a throttled Lighthouse "network
    // dependency tree" audit against bloomintegratedhealth.com, a deployed instance).
    // Maximum critical path latency 899 ms, and the culprits were exactly the round trips
    // the 2026-08-11 comment above named as unmeasured: EVERY public page request —
    // verified against this build's own manifest, routes/home, routes/page AND
    // routes/page.child all carry the identical
    // `[social-meta-*.css, primitives-*.css, modules-*.css]` triple on top of root.css —
    // four render-blocking stylesheets for a set of files not one visitor to a single
    // public page could ever avoid needing all of. That is the case Vite's default
    // per-chunk CSS splitting cannot see: it splits along the JS MODULE graph, which is
    // right for genuinely optional code (Monaco stays its own `editor-*.css`, loaded only
    // when the workbench's code editor opens — untouched by this), but here it was
    // splitting three chunks every public route already requires together, buying zero
    // lazy-load benefit for a full extra round trip apiece.
    //
    // `modules-*.css` is the (near-empty on a modules-less instance, but not always)
    // `app/modules/index.ts` registry — imported by literally every route, workbench
    // included (routes/workbench.* all carry it too). `primitives-*.css` is the shared
    // component library (42 KB) — same story. The chunk Rollup happened to name after
    // `lib/social-meta.ts` is NOT that file's own styles (it has none — OpenGraph tags are
    // markup, not CSS); it is wherever Rollup's automatic grouping landed the hero/page
    // styles that share an import path with it, which is why the fix targets the SOURCE
    // MODULES proven load-bearing above, not the incidental chunk name.
    //
    // Scoped to exactly those module paths, explicitly NOT a blanket "merge
    // everything" — the 2026-08-11 problem (Monaco's 74 KB riding along) is exactly what a
    // broad manualChunks classifier could reintroduce by accident. Anything not matched
    // here keeps Vite's default per-route splitting, unchanged.
    //
    // `/app/components/primitives/` WAS matched here and was removed 2026-09-08
    // (BACKLOG-0129). It was the accident this comment warns about: the branch forced ALL
    // ~57 primitives into one chunk, and because the document shell needs six of them, the
    // other 51 — ImagePicker, Table, Select, DragHandle, ImageUpload, workbench-only every
    // one — were downloaded by every public visitor. Deep-path imports in `root.tsx` and
    // `SiteNav.tsx` could not fix that on their own, and neither could a `sideEffects`
    // declaration (tried, measured, changed nothing: the classifier, not tree-shaking, was
    // the cause). Measured on a public page, whole-closure, brotli, both ways:
    //
    //     branch kept     12 requests   412,058 raw   116,446 br
    //     branch removed  15 requests   363,680 raw   104,254 br
    //
    // Three more multiplexed requests for 12 KB less over the wire — taken deliberately,
    // and the numbers are here so the next person can re-argue it with data rather than
    // preference.
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (
            id.includes("/app/modules/index.ts") ||
            id.includes("/app/lib/social-meta.ts") ||
            // `page-view.tsx` — the SAME `[social-meta, primitives, modules]` measurement
            // above also showed a fourth chunk after the first merge (renamed "page-view",
            // not "social-meta" — Rollup names a shared chunk after whichever of its
            // modules it picks, which shifted once the others left it). Used by exactly
            // home/page/page.child — every public content route, identically — and by
            // nothing in the workbench, so merging it costs the workbench nothing and
            // saves every public visitor one more round trip.
            id.includes("/app/components/page-view.tsx")
          ) {
            return "public-vendor";
          }
        },
      },
    },
  },
});
