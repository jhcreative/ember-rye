// The Shop console (ECOM-FRESH-M2d, ADR-0047) — the ecom module's `Editor` surface,
// mounted on the /shop pillar's "Sellables" tab. A LIST of the pillar's sellable pages
// built to the house admin-list pattern (ADR-0031: a Table with a thumbnail+name row),
// with an in-console `+Sellable` that create-and-navigates into the new item's editor.
//
// WHY BOTH THIS AND THE COMMERCE TAB. They answer different questions, which is why Blog
// ships both a console and a per-item editor and why M2d does too:
//
//   • The COMMERCE TAB is for authoring ONE sellable. A sellable IS a page, so its price
//     belongs where its title and images are — one screen answers "is it live and priced?"
//   • THIS CONSOLE is for CATALOGUE SCALE. "What is out of stock, or has no price?" across
//     forty items is one screen here and forty page-visits otherwise.
//
// A sellable IS a core child page (ADR-0058) — this console does NOT change that. It
// composes core's page list/create with the module's own extension read/write, so the
// whole lifecycle is reachable INSIDE Shop instead of the item being a loose child in All
// Pages. Client-side fetch (same-origin cookie carries the editor session).
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { Badge } from "../../components/primitives/Badge";
import { Button } from "../../components/primitives/Button";
import { Pointer } from "../../components/primitives/Pointer";
import { useToast } from "../../components/primitives/Toast";
import { moveInOrder } from "../../lib/page-tree";
import { sessionIsExpired } from "../../lib/session-expired";
import { Table } from "../../components/primitives/Table";
import type { TableColumn } from "../../components/primitives/Table";
import type { ModuleEditorProps } from "../types";
import {
  createSellable,
  fetchSellableRows,
  putShopOrder,
  type SellableListRow,
} from "./ecom-api";
import styles from "./SellableAdmin.module.scss";

type Status = "loading" | "ready" | "error";

export function SellableAdmin({ pillarSlug }: ModuleEditorProps) {
  const navigate = useNavigate();
  const [status, setStatus] = useState<Status>("loading");
  const [rows, setRows] = useState<SellableListRow[]>([]);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const toast = useToast();
  const [reordering, setReordering] = useState(false);

  const reload = useCallback(async () => {
    try {
      setRows(await fetchSellableRows(pillarSlug));
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }, [pillarSlug]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Reorder (BACKLOG-0194) — the Pages tab's pattern: the move submits the whole sibling
  // order and the list shows the new sequence only after the backend confirms (the reload),
  // never optimistically (AC-UPM04.03). The rows the console holds ARE the pillar's
  // children in `sort_order` (GET /api/pages orders that way), so their slugs are the order.
  const move = useCallback(
    async (index: number, direction: "up" | "down") => {
      setReordering(true);
      const result = await putShopOrder(
        pillarSlug,
        moveInOrder(
          rows.map((r) => r.slug),
          index,
          direction,
        ),
      );
      if (!result.ok) {
        if (!sessionIsExpired()) toast({ dedupeKey: "shop-order", tone: "error", message: result.message });
        setReordering(false);
        return;
      }
      await reload();
      setReordering(false);
    },
    [pillarSlug, rows, reload, toast],
  );

  // +Sellable create-and-navigate: make the child page + seed its extension, then route
  // straight into the new item's editor. The list is left behind (we navigate away), so
  // no reload is needed here.
  const onAdd = useCallback(async () => {
    setCreating(true);
    setCreateError(null);
    try {
      const slug = await createSellable(pillarSlug);
      navigate(`/workbench/${slug}`);
    } catch (e) {
      setCreateError(
        e instanceof Error ? e.message : "Could not create the sellable.",
      );
      setCreating(false);
    }
  }, [pillarSlug, navigate]);

  // Loading is the Table's own skeleton (BACKLOG-0451, PQ-33), drawn below.
  if (status === "error") {
    return (
      <p className={styles.state} role="alert">
        The sellables could not be loaded.
      </p>
    );
  }

  const columns: TableColumn<SellableListRow>[] = [
    {
      key: "name",
      header: "Name",
      sortable: true,
      accessor: (s) => s.title,
      // First column: thumbnail + name. Activating column 0 opens the item editor (Table
      // wires onRowActivate on it) — the same door as a row click (PQ-10).
      cell: (s) => (
        <span className={styles.nameCell}>
          {s.thumbUrl ? (
            <img
              className={styles.thumb}
              src={s.thumbUrl}
              alt=""
              width={36}
              height={36}
            />
          ) : (
            <span className={styles.thumbEmpty} aria-hidden="true" />
          )}
          <span className="tlr-page-title">{s.title}</span>
        </span>
      ),
    },
    {
      key: "actions",
      skeleton: "short",
      header: "",
      // Edit sits immediately after the name, as it does on every other admin grid
      // (the Pages list sets the pattern) — same position, same `variant="text"` Button,
      // same `.tlr-admin-row-actions` wrapper. Row-click and first-column activation
      // still open the same editor; this is the visible door (PQ-10).
      cell: (s, ctx) => (
        <div className="tlr-admin-row-actions">
          <Button variant="text" to={`/workbench/${s.slug}`}>
            Edit
          </Button>
          {/* The shop's order is merchandising — the first decision a shop makes — and the
              console never had a control for it (BACKLOG-0194): the sequence was import
              order, and a column sort LOOKED like control and changed nothing on the site
              (PQ-5). Same row pattern as the Pages tab: keyboard-operable up/down, dimmed
              and inert while a column sort overrides the manual order. */}
          <ShopReorder
            index={rows.indexOf(s)}
            count={rows.length}
            overridden={ctx.sorted || reordering}
            onMove={move}
          />
        </div>
      ),
    },
    {
      key: "price",
      skeleton: "short",
      header: "Price",
      sortable: true,
      // The SERVER-formatted price (cents-safe) — the ONE price string, so the console,
      // the page and the crawler all read the same number. An em dash when there is no
      // extension row yet: honest, never a blank cell.
      accessor: (s) => s.priceDisplay ?? "",
      cell: (s) =>
        s.priceDisplay ? (
          <span className={styles.price}>{s.priceDisplay}</span>
        ) : (
          <span className={styles.hint}>—</span>
        ),
    },
    {
      key: "stock",
      skeleton: "short",
      header: "Stock",
      accessor: (s) => s.stockLabel,
      cell: (s) => <span className={styles.stock}>{s.stockLabel}</span>,
    },
    {
      key: "status",
      skeleton: "short",
      header: "Status",
      sortable: true,
      accessor: (s) => s.status,
      cell: (s) => (
        <Badge status={s.status === "published" ? "green" : "neutral"}>
          {s.status}
        </Badge>
      ),
    },
  ];

  return (
    <>
      {createError ? (
        <p role="alert" className="tlr-admin-error">
          {createError}
        </p>
      ) : null}
      <Table
        columns={columns}
        rows={rows}
        rowKey={(s) => s.pageId}
        loading={status === "loading"}
        searchable
        countUnit="sellable"
        // Honest empty state — an item-less shop says so, with the +action to hand.
        emptyMessage="Nothing for sale yet — add your first."
        onRowActivate={(s) => navigate(`/workbench/${s.slug}`)}
        toolbarAction={
          <Button
            variant="text"
            className="tlr-view-link"
            onClick={onAdd}
            disabled={creating}
          >
            {creating ? "Adding…" : "+Sellable"}
          </Button>
        }
      />
    </>
  );
}

/** The Pages tab's reorder cell, for the console (BACKLOG-0194): two icon buttons, real
 *  buttons (keyboard-operable by construction, PQ-10), the group and the overridden state
 *  read exactly as `ReorderControls` in workbench.pages.tsx — one vocabulary, one stylesheet
 *  rule (`.tlr-admin-reorder`). Not the route-action Form: the console is client-side. */
function ShopReorder({
  index,
  count,
  overridden,
  onMove,
}: {
  index: number;
  count: number;
  overridden: boolean;
  onMove: (index: number, direction: "up" | "down") => void;
}) {
  return (
    <div
      className={overridden ? "tlr-admin-reorder tlr-admin-reorder--overridden" : "tlr-admin-reorder"}
      role="group"
      aria-label="Reorder"
      title={overridden ? "Clear the column sort to reorder" : undefined}
    >
      <Button
        variant="icon"
        disabled={overridden || index <= 0}
        label="Move up"
        icon={<Pointer direction="up" />}
        onClick={() => onMove(index, "up")}
      />
      <Button
        variant="icon"
        disabled={overridden || index >= count - 1}
        label="Move down"
        icon={<Pointer direction="down" />}
        onClick={() => onMove(index, "down")}
      />
    </div>
  );
}
