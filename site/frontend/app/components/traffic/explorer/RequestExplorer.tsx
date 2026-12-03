import { lazy, Suspense, useState } from "react";

import { SidePanel } from "../../primitives/SidePanel";

import l from "../ledger.module.scss";
import s from "../traffic.module.scss";
import { classLabel } from "../../../lib/traffic/classes";
import type { Period, TrafficClass } from "../../../lib/traffic/types";

// "Every request" (BACKLOG-0265 S4; ticket view 5, Jony D-38): the Table primitive over the
// period's hourly aggregates, filterable by kind, who, status, path and site address — so the
// `rebuild.` alias shows up as its own host. Never a raw log line, never an address (O-4).
//
// FETCHED WHEN OPENED (D-38). It's the power tool, and most visits never open it, so the page
// load pays for neither its rows nor its code: this shell is the disclosure, and opening it
// loads `ExplorerBody` (a lazy chunk) which fetches the rows. The hero's class filter pre-sets
// the Kind filter, visibly (§2.8).

const ExplorerBody = lazy(() => import("./ExplorerBody"));

export function RequestExplorer({ period, selected }: { period: Period; selected: TrafficClass | null }) {
  // John, 2026-10-02: the explorer opens from a link on the period switch's line, in a WIDE side
  // panel, instead of a disclosure under the table. Still fetched when opened (D-38): the panel
  // mounts ExplorerBody only while it is open.
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={s.barLink} onClick={() => setOpen(true)}>
        Request explorer
      </button>
      <SidePanel open={open} onClose={() => setOpen(false)} title="Every request" xwide>
        {open ? (
          <Suspense
            fallback={
              <p className={l.note} role="status">
                Opening the request explorer…
              </p>
            }
          >
            <ExplorerBody period={period} selected={selected} kind={classLabel} />
          </Suspense>
        ) : null}
      </SidePanel>
    </>
  );
}
