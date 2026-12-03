// Shop analytics: the client and its types (BACKLOG-0283d). They mirror
// `backend/analytics_schemas.py` field for field. Their own file because `ecom-api.ts` sits on
// BACKLOG-0233's length ratchet.

import { workbenchFetch } from "../../lib/session-expired";

export type Period = "today" | "7d" | "30d";
export type Source = "server log" | "browser" | "orders";

export interface VisitPoint {
  t: string;
  /** null: the server log has no finalized record here (a gap, not a zero). */
  count: number | null;
}
export interface VisitSeries {
  path: string;
  total: number;
  previous_total: number;
  points: VisitPoint[];
}
export interface FunnelStep {
  step: "cart_add" | "checkout_start" | "submitted" | "paid";
  label: string;
  source: Source;
  count: number;
}
export interface ProductRow {
  slug: string;
  title: string;
  path: string;
  visits: number;
  points: VisitPoint[];
  median_seconds: number | null;
  leaves: number;
  adds: number;
  units_sold: number;
}
export interface ShopAnalytics {
  period: Period;
  bucket: "hour" | "day";
  start: string;
  end: string;
  log_available: boolean;
  landing: VisitSeries;
  products_total: VisitSeries;
  landing_median_seconds: number | null;
  landing_leaves: number;
  products_median_seconds: number | null;
  products_leaves: number;
  funnel: FunnelStep[];
  paid_of_submitted_pct: number | null;
  not_paid: { total: number; declined: number; left: number; open: number };
  products: ProductRow[];
}

export type Loaded =
  | { ok: true; data: ShopAnalytics }
  | { ok: false; message: string };

/** Never throws: a failure is a sentence the view shows (PQ-5), not a spinner. */
export async function fetchShopAnalytics(
  period: Period,
  signal?: AbortSignal,
): Promise<Loaded> {
  try {
    const res = await workbenchFetch(
      `/api/modules/ecom/analytics?period=${period}`,
      {
        credentials: "same-origin",
        signal,
      },
    );
    if (!res.ok)
      return {
        ok: false,
        message: `Couldn't load the shop's numbers (${res.status}). Reload to try again.`,
      };
    return { ok: true, data: (await res.json()) as ShopAnalytics };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return {
      ok: false,
      message: "Couldn't reach the server. Reload to try again.",
    };
  }
}
