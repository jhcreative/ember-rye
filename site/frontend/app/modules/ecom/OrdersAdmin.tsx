// Ecom module — the ORDERS view (ecom09, story M8), one route below the Commerce tab at
// The shop pillar's Orders tab (/workbench/shop/x/orders, ShopTabs.tsx — 2026-09-09; the old
// /workbench/commerce/ecom/orders stays as an alias for emailed deep links) — the `siteConfigViews` seam M6b opened for the payment
// evidence document, reused because the reasoning is the same: a list is not a settings
// panel, and dropping a grid into the two-column tab would fight its rhythm (PQ-15).
//
// WHAT A MERCHANT DOES HERE, in order of how often: see what was paid and not yet shipped;
// mark a parcel as gone (with the tracking they typed into the carrier's site); record a
// refund they executed in the processor's portal; and, rarely, resend a receipt that never
// arrived. The CSV is for the books and lives with the list, not on a settings page.
//
// EVERY NUMBER IS THE SERVER'S. The order is rendered from what the transaction recorded at
// the sale — the discount, the tier, the tax — never recomputed from today's config.
//
// THE RECEIPT STATE IS SHOWN. `receipt_error` is a real state a paid order can be in (the
// money moved, the message did not) and hiding it is the fake status PQ-5 forbids; it gets a
// quiet badge on the row (Receipt failed, or Receipt not set up when the site has no sending key:
// never "failed", John's F-11 ruling), a one-line notice in the detail and a Resend, nothing
// dramatic. A column reading "sent" on every row was ink that earned nothing (BACKLOG-0323).
//
// THE VIEW IS THE URL (BACKLOG-0323). State, search, dates and page are query params, read by
// `orders-query.ts`; every filter is the server's, because the list is a page of 50 and a filter
// on one page would report that page as the whole shop.
//
// AN ORDER OPENS IN THE SIDE PANEL (John, 2026-10-03: "make each order row clickable so side
// panel opens with all info"; "move it side panel instead of open/close inline"). The house
// pattern is ReviewsTable's: the Table's `onRowActivate` door opens the SidePanel primitive (a
// native modal <dialog>: focus trap, Escape, inert page). The open order is `?order=<id>`
// (`order-panel-url.ts`): a row pushes it, so Back closes the panel; a deep link opens it; closing
// returns focus to the row's own button.

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";

import { Badge } from "../../components/primitives/Badge";
import { SidePanel } from "../../components/primitives/SidePanel";
import { WorkbenchSection } from "../../components/WorkbenchSection";
import { Table } from "../../components/primitives/Table";
import type { TableColumn } from "../../components/primitives/Table";

import styles from "./OrdersAdmin.module.scss";

import {
  fetchOrder,
  fetchOrders,
  postOrderAction,
  type Order,
  type OrderAction,
  type OrderPage,
} from "./orders-api";
import { OrderDetail, type PanelSaid } from "./OrderDetail";
import { openOrderId, withOrder, withoutOrder } from "./order-panel-url";
import { stateWord } from "./order-text";
import { PAGE_SIZE, emptyLine, pagerPages, receiptBadge } from "./orders-list";
import { OrdersFilters } from "./OrdersFilters";
import {
  apiQuery,
  browserTimeZone,
  paramsForView,
  viewFromParams,
  type OrdersView,
} from "./orders-query";
import { ORDERS_WORDS as W } from "./orders-words";
import { formatPlaced, shipToCell } from "./ship-address";

// BACKLOG-0279: the list is the Table primitive, like every other Workbench list. It rules edge
// to edge (ADR-0106) and stacks on a phone (0268). No column sorts: the order is fixed by the
// view on the server (To ship oldest first, every other view newest first, BACKLOG-0323).
// Email is back beside Ship to (John, 2026-10-03: "show email address in order table as before").
function columns(timeZone: string): TableColumn<Order>[] {
  return [
    {
      key: "number",
      header: W.columns.order,
      accessor: (o) => o.number,
      cell: (o) => (
        <span className={styles.orderCell} data-tlr-order-row={o.id}>
          <span className="tlr-page-title">{o.number}</span>
          {o.is_gift ? <Badge status="neutral">{W.giftBadge}</Badge> : null}
          {o.buyer_note ? <Badge status="neutral">{W.noteBadge}</Badge> : null}
          {receiptBadge(o) ? <Badge status="neutral">{receiptBadge(o)}</Badge> : null}
        </span>
      ),
    },
    {
      key: "placed",
      header: W.columns.placed,
      accessor: (o) => formatPlaced(o.created_at, { timeZone }),
    },
    { key: "email", header: W.columns.email, accessor: (o) => o.buyer_email },
    { key: "shipTo", header: W.columns.shipTo, accessor: shipToCell },
    {
      key: "items",
      header: W.columns.items,
      align: "end",
      accessor: (o) => String(o.lines.reduce((n, l) => n + l.quantity, 0)),
    },
    {
      key: "total",
      header: W.columns.total,
      align: "end",
      accessor: (o) => o.amount_display,
    },
    { key: "state", header: W.columns.state, accessor: (o) => stateWord(o.state) },
  ];
}

/** The order row's own button (the Table's activate door), found by the id its cell carries. */
function rowTrigger(id: string): HTMLButtonElement | null {
  return (
    document
      .querySelector(`[data-tlr-order-row="${CSS.escape(id)}"]`)
      ?.closest("button") ?? null
  );
}

// THE WHOLE ROW OPENS THE ORDER (PQ-10: a pointer user clicks the row, not a 16px word in it).
// The row's first-cell button stays the one accessible trigger (keyboard, AT, Enter/Space);
// a click elsewhere on the row is handed to it. A click on another control, or one that ends a
// text selection (the owner copying an email out of the row), is left alone.
function delegateRowClick(e: MouseEvent<HTMLDivElement>) {
  const target = e.target as HTMLElement;
  if (target.closest("button, a, input, select, textarea, label, [role=button]")) return;
  if ((window.getSelection()?.toString() ?? "") !== "") return;
  const row = target.closest("tbody tr");
  const trigger = row?.querySelector<HTMLButtonElement>("[data-tlr-order-row]")?.closest("button");
  if (!trigger) return;
  trigger.focus();
  trigger.click();
}

export function OrdersAdmin() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const view = viewFromParams(params);
  const query = apiQuery(view, PAGE_SIZE);
  const [result, setResult] = useState<OrderPage | null>(null);
  const [failed, setFailed] = useState(false);
  /** Bumped after an action, so the list re-reads the server (a shipped order leaves To ship). */
  const [reload, setReload] = useState(0);
  const lastQuery = useRef<string | null>(null);
  /** The page count last known, so the pager stays put while the next page loads (S4 #9). */
  const [lastPages, setLastPages] = useState(1);
  const openId = openOrderId(params);
  const openRef = useRef(openId);
  openRef.current = openId;
  /** Whether THIS page pushed the open order onto history, so closing can step back over it. */
  const pushed = useRef(false);
  /** The order in the panel: the server's latest copy (the row's, a fetch by id, or an action's). */
  const [shown, setShown] = useState<Order | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<OrderAction | null>(null);
  // The panel's own status line. The Workbench toast stays silent while a modal owns the screen
  // (Toast.tsx `isModalOpen`), so every outcome of a move made IN the panel is said IN the panel.
  const [said, setSaid] = useState<PanelSaid | null>(null);
  const say = (text: string, tone: PanelSaid["tone"]) => setSaid({ text, tone, at: Date.now() });
  const orders = result?.items ?? null;
  const timeZone = result?.shop_timezone ?? browserTimeZone();
  const shipsToCountry = result?.ships_to_country ?? null;

  useEffect(() => {
    let live = true;
    // A new view clears the list; a re-read after an action keeps it on screen until it lands.
    if (lastQuery.current !== query) {
      setResult(null);
      setFailed(false);
      lastQuery.current = query;
    }
    fetchOrders(query)
      .then((page) => {
        if (!live) return;
        setResult(page);
        setLastPages(pagerPages(1, page.total, 1));
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [query, reload]);

  // THE DEEP LINK ALWAYS OPENS ITS ORDER (Cesar's review). The order may be fulfilled already,
  // or past this page — so when it is not a row on screen, it is fetched by id.
  useEffect(() => {
    let live = true;
    if (!openId) {
      pushed.current = false;
      setShown(null);
      return;
    }
    const row = orders?.find((o) => o.id === openId);
    if (row) setShown(row);
    else if (orders !== null)
      fetchOrder(openId)
        .then((order) => live && setShown((cur) => (cur?.id === order.id ? cur : order)))
        .catch(() => live && setShown(null));
    return () => {
      live = false;
    };
  }, [openId, orders]);

  // A different order starts with an empty tracking/refund note and nothing said.
  useEffect(() => {
    setNote("");
    setSaid(null);
  }, [openId]);

  // Said once, then gone after 5 s, like every Workbench toast (PQ-14).
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), 5000);
    return () => clearTimeout(timer);
  }, [said]);

  // A new view is a new history entry, so Back returns to the view before it.
  function show(next: OrdersView) {
    setParams(paramsForView(next, params));
  }

  function open(o: Order) {
    if (o.id === openId) return;
    setShown(o);
    pushed.current = !openId;
    setParams(withOrder(params, o.id), { replace: Boolean(openId) });
  }

  // Every way out (Escape, the backdrop, the close button) arrives here once, from the dialog's
  // native `close`. When the URL closed it (Back), there is nothing left to do.
  function close() {
    const id = openRef.current;
    if (!id) return;
    if (pushed.current) {
      pushed.current = false;
      navigate(-1);
    } else {
      setParams(withoutOrder(params), { replace: true });
    }
    requestAnimationFrame(() => rowTrigger(id)?.focus());
  }

  function replaceOrder(fresh: Order) {
    setResult((current) =>
      current
        ? {
            ...current,
            items: current.items.map((o) => (o.id === fresh.id ? fresh : o)),
          }
        : current,
    );
    setShown((cur) => (cur?.id === fresh.id ? fresh : cur));
  }

  async function act(order: Order, action: OrderAction) {
    setBusy(action);
    try {
      const outcome = await postOrderAction(order.id, action, note);
      if (outcome.ok) {
        // HONEST: the panel and the row show the order the server returned, never a guess; then
        // the list re-reads, so an order that left this view (shipped, out of To ship) leaves it.
        replaceOrder(outcome.order);
        setReload((n) => n + 1);
        setNote("");
        say(
          action === "fulfil"
            ? W.toast.shipped(order.number)
            : action === "refund"
              ? W.toast.refunded(order.number)
              : outcome.order.receipt_notice
                ? W.toast.receiptNotice(order.number, outcome.order.receipt_notice)
                : W.toast.resent(order.number),
          outcome.order.receipt_error && action === "resend-receipt" ? "error" : "success",
        );
      } else {
        say(outcome.message, "error");
        // A refused resend still RECORDED its reason on the row (502 + receipt_error); show
        // the row as the server now has it rather than the stale one.
        if (action === "resend-receipt") {
          fetchOrder(order.id)
            .then(replaceOrder)
            .catch(() => undefined);
        }
      }
    } finally {
      setBusy(null);
    }
  }

  const total = result?.total ?? 0;
  const pages = pagerPages(view.page, result ? result.total : null, lastPages);
  const empty = emptyLine(view);

  return (
    // Title, its filters, the pager and the CSVs, pinned together (ADR-0105 rules 1, 4 and 6; John,
    // 2026-10-01: "never let wayfinding (titles) and actions (buttons) scroll out of sight").
    <WorkbenchSection
      title={W.title}
      actions={<OrdersFilters view={view} pages={pages} onView={show} />}
    >
      <div className={styles.page}>
        {failed ? (
          <p className="tlr-admin-hint">{W.loadFailed}</p>
        ) : orders === null ? (
          <p className="tlr-admin-hint">{W.loading}</p>
        ) : orders.length === 0 ? (
          // The honest empty state: for "To ship", nothing waiting IS the good news. Past page 1
          // it is only this page that is empty, and the way back is offered (PQ-5).
          <p className="tlr-admin-hint">
            {empty.text}
            {empty.toFirst ? " " : null}
            {empty.toFirst ? (
              <button
                type="button"
                className={styles.link}
                data-tlr-text-action=""
                onClick={() => show({ ...view, page: 1 })}
              >
                {W.toFirstPage}
              </button>
            ) : null}
          </p>
        ) : (
          <>
            <p className="tlr-admin-hint">{W.count(total, view.page, pages)}</p>
            {/* The row's own button is the keyboard door; this only widens the pointer target. */}
            <div className={styles.rows} onClick={delegateRowClick}>
              <Table
                columns={columns(timeZone)}
                rows={orders}
                rowKey={(o) => o.id}
                caption={W.title}
                pageSize={PAGE_SIZE}
                onRowActivate={open}
              />
            </div>
          </>
        )}
      </div>
      <SidePanel
        open={openId !== null && shown !== null}
        onClose={close}
        title={shown ? W.orderHeading(shown.number) : W.title}
        titleTransform="none"
        wide
      >
        {shown ? (
          <OrderDetail
            order={shown}
            note={note}
            setNote={setNote}
            busy={busy}
            act={act}
            shipsToCountry={shipsToCountry}
            timeZone={timeZone}
            said={said}
            say={say}
          />
        ) : null}
      </SidePanel>
    </WorkbenchSection>
  );
}
