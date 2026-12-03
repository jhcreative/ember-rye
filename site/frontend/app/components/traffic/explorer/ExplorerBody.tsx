import { useEffect, useRef } from "react";
import { useFetcher } from "react-router";

import { Table, type TableColumn } from "../../primitives/Table";
import e from "./explorer.module.scss";
import type { Result } from "../../../lib/traffic/api.server";
import type { RequestRow, RequestsResponse } from "../../../lib/traffic/ledger-types";
import type { Period, TrafficClass } from "../../../lib/traffic/types";

// The request explorer's body (BACKLOG-0265 S4, D-38): a lazy chunk, loaded the first time an
// owner opens the explorer, and the fetch of its rows. Split from the route chunk because most
// visits never open it (C-16: split, don't raise the budget). The rows come from
// `/workbench/audience/requests` (a resource route: cookie + timeout on the server hop).
//
// IMPORTS ONLY PRIMITIVES (already paid by other routes) and its own stylesheet. Anything it
// shared with the route chunk would be hoisted into a third chunk and counted twice over; the
// class labels therefore arrive as a prop from the shell, which already holds them.

const PERIOD_PHRASE: Record<Period, string> = { today: "today", "7d": "last 7 days", "30d": "last 30 days" };
const NO_AGENT = "No agent named";

const num = (n: number) => n.toLocaleString("en-US");

const columns = (kind: (id: string) => string): TableColumn<RequestRow>[] => [
  { key: "path", header: "Path", sortable: true, filter: "text" },
  { key: "kind", header: "Kind", filter: "select", accessor: (r) => kind(r.class_id) },
  { key: "who", header: "Who", filter: "select", accessor: (r) => r.family_label ?? NO_AGENT },
  {
    key: "status",
    header: "Status",
    sortable: true,
    filter: "select",
    filterOptions: "sorted",
    width: "88px",
    accessor: (r) => r.status,
  },
  { key: "host", header: "Site address", filter: "select", accessor: (r) => r.host },
  {
    key: "count",
    header: "Requests",
    sortable: true,
    align: "end",
    width: "104px",
    accessor: (r) => r.count,
  },
];

export default function ExplorerBody({
  period,
  selected,
  kind,
}: {
  period: Period;
  selected: TrafficClass | null;
  /** The hero's own labels (lib/traffic/classes.ts), so Kind reads as the rows above it do. */
  kind: (id: string) => string;
}) {
  const fetcher = useFetcher<Result<RequestsResponse>>();
  const loadedFor = useRef<string | null>(null);
  const url = `/workbench/audience/requests?period=${period}`;

  // Load on the first open, and again when the period changes while it is open.
  useEffect(() => {
    if (loadedFor.current === url) return;
    loadedFor.current = url;
    fetcher.load(url);
  }, [url, fetcher]);

  const result = fetcher.data;
  if (fetcher.state !== "idle" || !result) return <Reading period={period} />;
  if (!result.ok) {
    return (
      <p className={e.error} role="status">
        <span aria-hidden="true">△</span> Couldn&apos;t read traffic right now. {result.error.message}{" "}
        <button type="button" className={e.retry} onClick={() => fetcher.load(url)}>
          Try again
        </button>
      </p>
    );
  }
  return (
    <>
      {result.data.truncated ? (
        <p className={e.note}>
          Showing the {num(result.data.rows.length)} largest rows of {num(result.data.total_rows)}.
        </p>
      ) : null}
      <Table
        key={selected ?? ""}
        columns={columns(kind)}
        rows={result.data.rows}
        rowKey={(r) => `${r.host} ${r.path} ${r.class_id} ${r.family ?? ""} ${r.status}`}
        caption={`Every request by page, kind, who, status and site address, ${PERIOD_PHRASE[period]}. Source: server log.`}
        initialState={{
          sort: { key: "count", dir: "desc" },
          filters: selected ? { kind: kind(selected) } : {},
        }}
        countUnit="row"
        emptyMessage="No requests match these filters."
      />
    </>
  );
}

/** What is happening, in words (D-21: no spinner, no shimmer). */
function Reading({ period }: { period: Period }) {
  return (
    <p className={e.note} role="status">
      Reading every request for the {PERIOD_PHRASE[period]}…
    </p>
  );
}
