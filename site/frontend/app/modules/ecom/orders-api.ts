// Ecom module — the Orders tab's client and its types (ecom09, story M8). They mirror
// `backend/order_schemas.py` field for field, hand-written like the rest of the module's types
// (module routes are not in the core OpenAPI). Their own file because `ecom-api.ts` sits on
// BACKLOG-0233's length ratchet.
//
// EDITOR-ONLY. The order is the transaction as it was recorded — nothing here is recomputed
// from live config, because the tiers and the codes have moved on since the sale.

import { workbenchFetch } from "../../lib/session-expired";

const BASE = "/api/modules/ecom";

export type OrderState = "paid" | "fulfilled" | "refunded";

export interface OrderLine {
  title: string;
  slug: string;
  sellable_kind: string;
  quantity: number;
  unit_price_cents: number;
  unit_price_display: string;
  line_total_display: string;
  variant: { key: string; value: string }[];
  /** The SKU as sold (BACKLOG-0323); null on a line sold before ecom19. */
  sku: string | null;
}

export interface OrderTaxLine {
  state: string;
  /** A display string, `"7.25"` or `"6"`: never computed with. */
  rate_percent: string;
  tax_cents: number;
}

export interface Order {
  id: string;
  /** The short handle a merchant reads aloud; `id` is the link. */
  number: string;
  state: OrderState;
  buyer_email: string;
  currency: string;
  subtotal_cents: number;
  discount_cents: number;
  coupon_code: string | null;
  shipping_cents: number;
  shipping_waived: boolean;
  shipping_waived_reason: "threshold" | "coupon" | null;
  tax_cents: number;
  amount_cents: number;
  amount_display: string;
  ship_name: string | null;
  ship_line1: string | null;
  ship_line2: string | null;
  ship_city: string | null;
  ship_region: string | null;
  ship_postal_code: string | null;
  ship_country: string | null;
  created_at: string;
  updated_at: string;
  fulfilled_at: string | null;
  tracking_note: string | null;
  refunded_at: string | null;
  refund_note: string | null;
  /** `receipt_notice` and `receipt_state` (BACKLOG-0314) are worded on the server: render
   *  those, never `receipt_error` raw — a refused send is a state the merchant must see. */
  receipt_sent_at: string | null;
  receipt_error: string | null;
  receipt_notice: string | null;
  receipt_state: "sent" | "not_set_up" | "failed" | "not_sent";
  /** BACKLOG-0324: what the buyer wrote at checkout, normalised by the server. Untrusted text:
   *  render it as a React text node, never as markup. */
  buyer_note: string | null;
  /** BACKLOG-0325: a present. `ship_*` is then the RECIPIENT's, and the buyer is `buyer_email`. */
  is_gift: boolean;
  /** The card the owner writes by hand. Untrusted text, like the note. */
  gift_message: string | null;
  /** The processor's transaction id (`provider_ref`), the number a refund is found by in the
   *  processor's portal; null on a free order or one settled before ecom18. */
  payment_ref: string | null;
  /** The tax as charged, per state and rate (`tax_breakdown`); empty when none was computed. */
  tax_lines: OrderTaxLine[];
  lines: OrderLine[];
}

export interface OrderPage {
  items: Order[];
  total: number;
  page: number;
  page_size: number;
  /** The zone the date filters were read in: the shop's day. Placed prints in it. */
  shop_timezone: string;
  /** The shop's alpha-2 destination; a copied address names any other country. */
  ships_to_country: string | null;
}

/** The query `GET /orders` and both CSVs take (`order_schemas.OrderFilters`). */
export interface OrderFilterQuery {
  state?: OrderState;
  q?: string;
  placed_from?: string;
  placed_to?: string;
  tz?: string;
  /** BACKLOG-0324: only orders with a buyer's note. */
  has_note?: 1;
  /** BACKLOG-0325: only gift orders. */
  gift?: 1;
  page?: number;
  page_size?: number;
}

/** One page of a view. `query` is `orders-query.apiQuery`, so the list and the CSVs share it. */
export async function fetchOrders(query: string): Promise<OrderPage> {
  const res = await workbenchFetch(`${BASE}/orders?${query}`, {
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as OrderPage;
}

export async function fetchOrder(id: string): Promise<Order> {
  const res = await workbenchFetch(`${BASE}/orders/${id}`, {
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as Order;
}

export type OrderAction = "fulfil" | "refund" | "resend-receipt";

/** One of the three post-payment moves. Never throws: a refused move (409 — the order is
 *  not in a state that allows it) comes back as a message the merchant reads. */
export async function postOrderAction(
  id: string,
  action: OrderAction,
  note?: string,
): Promise<{ ok: true; order: Order } | { ok: false; message: string }> {
  try {
    const res = await workbenchFetch(`${BASE}/orders/${id}/${action}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body:
        action === "resend-receipt"
          ? undefined
          : JSON.stringify({ note: note ?? null }),
    });
    if (res.ok) return { ok: true, order: (await res.json()) as Order };
    const payload = (await res.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    return {
      ok: false,
      message:
        payload.error?.message ??
        `That did not go through — the server said ${res.status}.`,
    };
  } catch {
    return {
      ok: false,
      message: "The server could not be reached. Nothing was changed.",
    };
  }
}
