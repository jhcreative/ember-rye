// Ecom module — one order as readable rows and as the plain text Copy order writes (BACKLOG-0323,
// John's 2026-10-03 amendment: "side panel opens with all info in readable and copy-pastable").
// Pure, so the format is vitest-pinned; the panel renders `moneyRows` and `historyRows` too, so
// what the owner reads is what the owner copies.
//
// PACKING ORDER, fixed: the header, the note, the card, the parcel, who ordered, the goods, the
// money, then what happened since. A block or row the order does not have is absent: no empty
// caption, no "undefined" (PQ-5). The buyer's note and the card are untrusted text; here they are
// only ever strings in a string.

import { centsToDisplay } from "./money";
import type { Order, OrderLine, OrderState, OrderTaxLine } from "./orders-api";
import { ORDERS_WORDS as W } from "./orders-words";
import { addressLines, formatPlaced } from "./ship-address";

export type Row = [label: string, value: string];

export function stateWord(state: OrderState): string {
  return W.states[state];
}

/** `Tax (OH 7.25%, KY 6%)`: each state and rate that took tax, as charged. Plain `Tax` when the
 *  order predates the breakdown. */
export function taxLabel(lines: OrderTaxLine[] | undefined): string {
  const named = (lines ?? [])
    .filter((l) => l.tax_cents > 0)
    .map((l) => `${l.state} ${l.rate_percent}%`);
  return named.length ? `${W.money.tax} (${named.join(", ")})` : W.money.tax;
}

/** A line's pieces: `2 × Calm Tea (Small)`, `SKU CT-S`, `$16.00 each`, `$32.00`. */
export function itemParts(l: OrderLine): string[] {
  const variant = l.variant.length
    ? ` (${l.variant.map((v) => v.value).join(", ")})`
    : "";
  return [
    `${l.quantity} × ${l.title}${variant}`,
    l.sku ? `${W.sku} ${l.sku}` : null,
    `${l.unit_price_display} ${W.each}`,
    l.line_total_display,
  ].filter((p): p is string => Boolean(p));
}

/** `2 × Calm Tea (Small) · SKU CT-S · $16.00 each · $32.00` */
export function itemLine(l: OrderLine): string {
  return itemParts(l).join(" · ");
}

function shipping(o: Order): string | null {
  if (o.shipping_waived) {
    if (o.shipping_waived_reason === "threshold") return W.money.freeOverLine;
    if (o.shipping_waived_reason === "coupon") return W.money.freeCoupon;
    return W.money.free;
  }
  // A service order ships nothing: no Shipping row at all, never a "$0.00" for a box that isn't.
  if (o.shipping_cents > 0 || o.ship_line1) return centsToDisplay(o.shipping_cents, o.currency);
  return null;
}

/** Subtotal, discount (with its code), shipping, tax (with its states), total. */
export function moneyRows(o: Order): Row[] {
  const money = (cents: number) => centsToDisplay(cents, o.currency);
  const rows: (Row | null)[] = [
    [W.money.subtotal, money(o.subtotal_cents)],
    o.discount_cents > 0
      ? [
          o.coupon_code ? `${W.money.discount} (${o.coupon_code})` : W.money.discount,
          `-${money(o.discount_cents)}`,
        ]
      : null,
    shipping(o) !== null ? [W.money.shipping, shipping(o) as string] : null,
    o.tax_cents > 0 ? [taxLabel(o.tax_lines), money(o.tax_cents)] : null,
    [W.money.total, o.amount_display],
  ];
  return rows.filter((r): r is Row => r !== null);
}

/** What happened after the sale, each row only when it happened. */
export function historyRows(o: Order, timeZone: string, now?: Date): Row[] {
  const when = (iso: string) => formatPlaced(iso, { timeZone, now });
  const receipt =
    o.receipt_state === "sent" && o.receipt_sent_at
      ? W.receiptSent(when(o.receipt_sent_at))
      : o.receipt_notice;
  const rows: (Row | null)[] = [
    o.fulfilled_at ? [W.shipped, when(o.fulfilled_at)] : null,
    o.tracking_note ? [W.tracking, o.tracking_note] : null,
    o.refunded_at ? [W.refunded, when(o.refunded_at)] : null,
    o.refund_note ? [W.refundNote, o.refund_note] : null,
    receipt ? [W.receipt, receipt] : null,
    o.payment_ref ? [W.paymentRef, o.payment_ref] : null,
  ];
  return rows.filter((r): r is Row => r !== null);
}

const pair = ([label, value]: Row) => `${label}: ${value}`;

/** The whole order as Copy order writes it: `\n`-separated blocks, a blank line between. */
export function orderText(
  o: Order,
  opts: { shipsToCountry: string | null; timeZone: string; now?: Date },
): string {
  const placed = formatPlaced(o.created_at, { timeZone: opts.timeZone, now: opts.now });
  const address = addressLines(o, opts.shipsToCountry);
  const blocks: (string[] | null)[] = [
    [`${W.orderHeading(o.number)} · ${stateWord(o.state)}`, pair([W.placed, placed])],
    o.buyer_note ? [`${W.noteCaption}:`, o.buyer_note] : null,
    o.is_gift
      ? [`${W.giftCaption}:`, ...(o.gift_message ? [o.gift_message] : []), W.giftInstruction]
      : null,
    address.length ? [`${W.shipToCaption}:`, ...address] : null,
    [pair([W.emailCaption, o.buyer_email])],
    o.lines.length ? [`${W.itemsCaption}:`, ...o.lines.map(itemLine)] : null,
    moneyRows(o).map(pair),
  ];
  const history = historyRows(o, opts.timeZone, opts.now);
  if (history.length) blocks.push(history.map(pair));
  return blocks
    .filter((b): b is string[] => b !== null)
    .map((b) => b.join("\n"))
    .join("\n\n");
}
