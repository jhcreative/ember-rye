// BACKLOG-0561 (C1, Jony's sign-off walk, 2026-12-02): the checkout's email step opens with one
// line that says what is being bought, so a buyer typing an address can see the order without
// going back. Pure, so it unit-tests without a DOM; the numbers are the cart's own (the subtotal
// the drawer already shows, the lines' quantities), never a new derivation.

import { DEFAULT_CURRENCY } from "./cart-shared";
import { subtotalCents, type CartLine } from "./cart-store";
import { centsToDisplay } from "./money";

const UNIT: Record<CartLine["sellable_kind"], [string, string]> = {
  event: ["seat", "seats"],
  physical_good: ["item", "items"],
  service: ["booking", "bookings"],
};

/** "Hollis Brand Quartet, 2 seats · $70.00", or "3 items · $112.00" for a mixed cart; "" when
 *  the cart is empty. A middle dot separates, never a dash (PQ-34). */
export function orderSummaryLine(lines: readonly CartLine[]): string {
  const live = lines.filter((l) => !l.unavailable && l.qty > 0);
  if (live.length === 0) return "";
  const currency = live[0].price_display.startsWith("$")
    ? "USD"
    : DEFAULT_CURRENCY;
  const total = centsToDisplay(subtotalCents([...live]), currency);
  if (live.length === 1) {
    const [one, many] = UNIT[live[0].sellable_kind] ?? ["item", "items"];
    return `${live[0].title}, ${live[0].qty} ${live[0].qty === 1 ? one : many} · ${total}`;
  }
  const count = live.reduce((n, l) => n + l.qty, 0);
  return `${count} items · ${total}`;
}

/** The line as the email step's first paragraph (nothing for an empty cart). */
export function appendOrderSummary(el: HTMLElement, lines: readonly CartLine[]): void {
  const summary = orderSummaryLine(lines);
  if (!summary) return;
  const p = document.createElement("p");
  p.className = "tlr-checkout__summary";
  p.textContent = summary;
  el.appendChild(p);
}
