import { Fragment } from "react";
import { AdminSurface } from "../modules/AdminSurface";

import type { ModuleEntry, ModuleRegistry } from "../modules/types";

// Shared by the Site tab (left-column panels: Email, Analytics, Social) and the Commerce
// tab (right-column panels: Payments) — one renderer so a module's config panel looks
// identical wherever its `siteConfigColumn` lands it (John, 2026-09-02: the left column
// moved from Commerce back to Site; this is the renderer both tabs now share instead of
// each keeping its own copy — PQ-4).
export function renderModuleConfigs(entries: [string, ModuleEntry][]) {
  return entries.map(([key, entry]) => {
    const SiteConfig = entry.SiteConfig!;
    return (
      <Fragment key={key}>
        <div className="tlr-section-head">
          <h2>{entry.siteConfigLabel ?? key}</h2>
        </div>
        {/* The boundary is OURS, deliberately (PERF-03). A module's SiteConfig is lazy now,
            and without this the nearest boundary is the ROUTE's — so a slow chunk would blank
            a whole column of the three-column Site tab rather than show one quiet line where
            the panel goes. It works either way; this decides WHERE the waiting is seen. */}
        <AdminSurface>
          <SiteConfig />
        </AdminSurface>
      </Fragment>
    );
  });
}

/** The registry entries for one `siteConfigColumn` side, in registry order. Core still
 *  names no module (ADR-0047) — the module declares its own side, defaulting to "left". */
export function moduleConfigsForColumn(registry: ModuleRegistry, column: "left" | "right") {
  return Object.entries(registry).filter(
    ([, entry]) => entry.SiteConfig && (entry.siteConfigColumn ?? "left") === column,
  );
}
