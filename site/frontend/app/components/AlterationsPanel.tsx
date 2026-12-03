import { useEffect, useState } from "react";

import type { components } from "../lib/api/types.gen";
import { AlterationsLedger } from "../routes/workbench.alterations";
import { Stack } from "./primitives";
import { workbenchFetch } from "../lib/session-expired";

type AlterationOut = components["schemas"]["AlterationOut"];

// The Alterations Ledger, lazy-loaded inside the Site tab's SidePanel (John, 2026-09-02 —
// moved off its own top-level tab; see workbench.alterations.tsx's own note). A plain
// client fetch on mount, matching SiteExport's own pattern for the same reason: this
// panel doesn't exist until someone opens it, so there is no route loader to hand it
// data — and it stays cheap for every Site tab visit that never opens it (the ledger
// endpoint is not called until it does).
export function AlterationsPanel() {
  const [alterations, setAlterations] = useState<AlterationOut[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    workbenchFetch("/api/alterations")
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          setError(`Failed to load the ledger (HTTP ${res.status}).`);
          return;
        }
        setAlterations((await res.json()) as AlterationOut[]);
        setError(null);
      })
      .catch(() => {
        if (!cancelled) setError("Could not reach the backend. Is the stack running?");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Honest-empty while the first fetch is in flight (PQ-5) — not a spinner over an empty
  // table, which would read as "there might be rows" for the instant before there provably
  // are or are not.
  if (loading) {
    return <p className="tlr-admin-hint">Loading…</p>;
  }

  // Stacked, not the route's own SeamBand composition (John, 2026-09-02) — see
  // AlterationsLedger's own note: SeamBand sizes against a real viewport plane, which a
  // SidePanel doesn't give it (measured: the ledger table was in the DOM but its parent
  // had collapsed to 0px tall). Plain flow needs no such assumption.
  // The ledger alone. Compare is a SidePanel opened from the "Compare" link beside the
  // Alterations title (John, 2026-10-02) — workbench.site.brand.tsx.
  return <AlterationsLedger alterations={alterations} error={error} />;
}
