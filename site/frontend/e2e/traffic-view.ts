// The e2e side of SmallMultiples' TABLE_ONLY (John, 2026-10-02: "make the table view the only view
// for now"). The specs can't import the component (it pulls in CSS modules), so the switch is
// mirrored here, and app/components/traffic/traffic-view.test.ts fails if the two ever disagree.
// While it is true, the chart's specs are `fixme` with this reason (reported as skipped, never as
// a pass), and the specs that walk the whole tab expect the table instead of the toggle.
export const TRAFFIC_TABLE_ONLY = true;
export const CHART_OFF =
  "the Traffic chart is off: the table is the only view for now (TABLE_ONLY, John 2026-10-02) — flip both switches to bring it back";
