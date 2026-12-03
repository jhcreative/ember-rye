import { useEffect, useState } from "react";
import { workbenchFetch } from "./session-expired";

// GA-06 — the Commerce tab's read-only visitor-count line. Fetched independently of
// `ContactForm`/`useForm` (GA-01's own note, binding on this hook): the count must never enter
// `form.values`, mark the form dirty, or ride the 900ms autosave PUT (Audience → Settings since ADR-0105) — it
// is a separate GET, read-only, wired to nothing the form owns. `GET /api/analytics/summary` is
// editor-tier (routers/analytics.py), so this carries `credentials: "include"`, the same
// mechanism every other client-side fetch of an authenticated admin endpoint in this app
// already uses (see `useSiteBindings.ts`, `FeedsEditor.tsx`).
//
// Explicit idle/loading/success/error states (DOD-5) rather than a bare nullable number: an
// unreachable backend and "zero pageviews recorded" are different facts, and collapsing them
// would misreport an outage as an empty site (PQ-5).
export type AnalyticsSummaryState =
  | { kind: "loading" }
  | { kind: "loaded"; totalPageviews: number }
  | { kind: "error" };

export function useAnalyticsSummary(): AnalyticsSummaryState {
  const [state, setState] = useState<AnalyticsSummaryState>({ kind: "loading" });

  useEffect(() => {
    let alive = true;
    workbenchFetch("/api/analytics/summary", { credentials: "include" })
      .then((res) => (res.ok ? (res.json() as Promise<{ total_pageviews?: unknown }>) : null))
      .then((body) => {
        if (!alive) return;
        if (body && typeof body.total_pageviews === "number") {
          setState({ kind: "loaded", totalPageviews: body.total_pageviews });
        } else {
          setState({ kind: "error" });
        }
      })
      .catch(() => {
        if (alive) setState({ kind: "error" });
      });
    return () => {
      alive = false;
    };
  }, []);

  return state;
}
