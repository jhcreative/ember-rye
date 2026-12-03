
// Workbench/auth chrome stylesheet (BACKLOG-0113).
//
// THIS IMPORT IS NOT REDUNDANT WITH routes/workbench.tsx. `routes.ts` declares TWO
// separate TOP-LEVEL workbench branches — `route("workbench", ...)` for the tabbed
// config layout, and `route("workbench/:slug", ...)` for the page editor. The second
// is NOT a child of the first, so a stylesheet imported by workbench.tsx never reaches
// this route or any of its six tabs. Caught by the Tier 3 instance e2e when
// /workbench/home lost its 24px admin gutter (`.tlr-admin-tabpanel` padding) while
// /workbench/site kept it — the two routes load different chunks.
import "../workbench.scss";
// /ops — agency-only configuration surface. Gated by the root loader (C-7).
// Day-0 stub (the SvelteKit variant also ships /ops as a stub at v1).
export default function Ops() {
  return (
    <div className="tlr-admin-stub">
      <h1>Ops</h1>
      <p>Agency configuration surface. Stub at v1, same as the Svelte variant.</p>
    </div>
  );
}
