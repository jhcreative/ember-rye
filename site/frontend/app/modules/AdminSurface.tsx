import { Suspense, type ReactNode } from "react";

/**
 * The boundary a module's LAZY admin surface renders behind (BACKLOG-0132).
 *
 * PEDAGOGY — why this exists at all:
 *   A module's editor tabs, item editor and site-config views are `ComponentType`s on its
 *   `ModuleEntry`. They used to be STATIC imports, which meant that installing a module put
 *   its whole admin frontend — Commerce tab, Orders, coupons, shipping, the email config —
 *   into the chunk that EVERY PUBLIC PAGE downloads, because the registry is imported by
 *   every route (ADR-0029) and is a `manualChunks` branch. Measured on a three-module
 *   instance: 91 KB of module code and 48 KB of workbench-only primitives on a brochure page,
 *   growing with each module a client buys.
 *
 *   Wrapping those fields in `React.lazy` moves them into their own chunks, which only the
 *   workbench routes ever ask for. `lazy()` returns something assignable to `ComponentType`,
 *   so no module contract changed — but a lazy component SUSPENDS, and a suspending component
 *   with no boundary above it throws. This is that boundary, in one place, so all three
 *   consumers behave the same.
 *
 *   It is NOT a general loading spinner. The registry itself stays static: which modules
 *   exist is still known synchronously, so nothing about how a PUBLIC page resolves a module
 *   changed. That distinction is what keeps this clear of ADR-0093's hydration question.
 */
export function AdminSurface({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<p className="tlr-admin-hint">Loading…</p>}>{children}</Suspense>
  );
}
