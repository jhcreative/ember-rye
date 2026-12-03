// Ecom module — the Orders view as a URL (BACKLOG-0323). Every filter lives in the address bar, so a
// deep link, Back and a reload all hold the view; the API query and both CSV links are derived
// from the same value, so the screen and the files cannot disagree. Pure: no DOM, no fetch.
//
// The URL names are the owner's (`from`, `to`, `state=all`); the API names are the contract's
// (`placed_from`, `placed_to`, no state for All). `order` is the emailed deep link and is never a
// filter: changing the view drops it.

import type { OrderFilterQuery, OrderState } from "./orders-api";

const BASE = "/api/modules/ecom";

export type ViewState = OrderState | "all";

export interface OrdersView {
  state: ViewState;
  q: string;
  /** Inclusive days in the shop's day, `YYYY-MM-DD`, or "" for none. */
  from: string;
  to: string;
  /** Has a note (BACKLOG-0324): `note=1` in the URL, `has_note=1` to the API. */
  note: boolean;
  /** Gift only (BACKLOG-0325): `gift=1` in the URL and to the API. */
  gift: boolean;
  page: number;
}

export const DEFAULT_VIEW: OrdersView = {
  state: "paid",
  q: "",
  from: "",
  to: "",
  note: false,
  gift: false,
  page: 1,
};

const STATES: readonly ViewState[] = ["paid", "fulfilled", "refunded", "all"];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const FILTER_KEYS = [
  "state",
  "q",
  "from",
  "to",
  "note",
  "gift",
  "page",
  "order",
] as const;

function day(value: string | null): string {
  return value && DAY.test(value) ? value : "";
}

export function viewFromParams(params: URLSearchParams): OrdersView {
  const state = params.get("state") as ViewState | null;
  const page = Number(params.get("page"));
  return {
    state: state && STATES.includes(state) ? state : DEFAULT_VIEW.state,
    q: params.get("q") ?? "",
    from: day(params.get("from")),
    to: day(params.get("to")),
    note: params.get("note") === "1",
    gift: params.get("gift") === "1",
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}

/** The view as URL params, defaults omitted, on top of any unrelated params in `keep`. */
export function paramsForView(
  view: OrdersView,
  keep: URLSearchParams = new URLSearchParams(),
): URLSearchParams {
  const out = new URLSearchParams(keep);
  for (const key of FILTER_KEYS) out.delete(key);
  if (view.state !== DEFAULT_VIEW.state) out.set("state", view.state);
  if (view.q) out.set("q", view.q);
  if (view.from) out.set("from", view.from);
  if (view.to) out.set("to", view.to);
  if (view.note) out.set("note", "1");
  if (view.gift) out.set("gift", "1");
  if (view.page > 1) out.set("page", String(view.page));
  return out;
}

/** Whether Clear Filters has anything to clear. The page is where you are, not a filter. */
export function isDefaultView(view: OrdersView): boolean {
  return (
    view.state === DEFAULT_VIEW.state &&
    !view.q.trim() &&
    !view.from &&
    !view.to &&
    !view.note &&
    !view.gift
  );
}

/** A new From or To, the range kept in order: a From after To moves To with it, and a To
 *  before From moves From. The server refuses a backwards range; the owner never sees that. */
export function withDates(
  view: OrdersView,
  change: { from: string } | { to: string },
): OrdersView {
  const next = { ...view, ...change, page: 1 };
  if (next.from && next.to && next.from > next.to) {
    if ("from" in change) next.to = next.from;
    else next.from = next.to;
  }
  return next;
}

/** Whether anything narrows the view beyond its state (the "No orders match." case). */
export function isNarrowed(view: OrdersView): boolean {
  return Boolean(
    view.q.trim() || view.from || view.to || view.note || view.gift,
  );
}

export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function filterQuery(view: OrdersView, tz: string | undefined): OrderFilterQuery {
  return {
    state: view.state === "all" ? undefined : view.state,
    q: view.q.trim() || undefined,
    placed_from: view.from || undefined,
    placed_to: view.to || undefined,
    has_note: view.note ? 1 : undefined,
    gift: view.gift ? 1 : undefined,
    tz,
  };
}

function encode(query: OrderFilterQuery): string {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined) out.set(key, String(value));
  return out.toString();
}

/** The `GET /orders` query string for one page of the view. Fetched from an effect, so the
 *  browser's own zone is read in the browser. */
export function apiQuery(view: OrdersView, pageSize: number): string {
  return encode({ ...filterQuery(view, browserTimeZone()), page: view.page, page_size: pageSize });
}

/**
 * A CSV of the whole view (every page). The browser saves the server's bytes and filename.
 *
 * `tz` is PASSED IN, from state set after mount (S4 review #3): an href is an attribute, so one
 * built during render is baked by SSR with the server's zone and hydration never patches it.
 * Without one the server uses the site's zone, or UTC.
 */
export function csvHref(kind: "shipping" | "books", view: OrdersView, tz?: string): string {
  const path = kind === "shipping" ? "orders/shipping.csv" : "orders.csv";
  return `${BASE}/${path}?${encode(filterQuery(view, tz))}`;
}
