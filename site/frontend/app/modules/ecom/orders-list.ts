// Ecom module — the Orders list's decisions, pure (v1.0.2 S4). Split from `OrdersAdmin.tsx` for the
// reason `checkout-flow.ts` is: `frontend-react` has no jsdom, so a rule left in a component is
// testable only through Docker.

import type { Order } from "./orders-api";
import { isNarrowed, type OrdersView } from "./orders-query";
import { ORDERS_WORDS as W } from "./orders-words";

/** The receipt's badge on a row, or null for none (S4 review #1). A site with no sending key is
 *  "not set up", a neutral fact the owner can fix, never "failed" (John's F-11 ruling, 0ba60735).
 *  "Receipt failed" is kept for a send that was attempted and refused. */
export function receiptBadge(o: Pick<Order, "receipt_state">): string | null {
  if (o.receipt_state === "failed") return W.receiptFailed;
  if (o.receipt_state === "not_set_up") return W.receiptNotSetUp;
  return null;
}

/** What an empty list says (S4 review #9, PQ-5). Past page 1 the view is not empty, only this page
 *  is, so it says that and offers page 1; "Nothing is waiting to ship" there would be false. */
export function emptyLine(view: OrdersView): {
  text: string;
  toFirst: boolean;
} {
  if (view.page > 1) return { text: W.noneOnPage, toFirst: true };
  if (isNarrowed(view)) return { text: W.noMatch, toFirst: false };
  if (view.state === "paid") return { text: W.nothingToShip, toFirst: false };
  return { text: W.noneHere, toFirst: false };
}

export const PAGE_SIZE = 50;

/** How many pages the pager offers. `total` is null while a page loads: the last known count holds,
 *  so the pager does not vanish under the owner's pointer. Never fewer than the page shown, so a
 *  page past the end keeps its way back. */
export function pagerPages(page: number, total: number | null, lastPages: number): number {
  const known = total === null ? lastPages : Math.max(1, Math.ceil(total / PAGE_SIZE));
  return Math.max(known, page);
}
