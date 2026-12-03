// Ecom module — one order, read in the Orders tab's SidePanel (ecom09, story M8; BACKLOG-0323 and
// John's 2026-10-03 amendment: "make each order row clickable so side panel opens with all info in
// readable and copy-pastable"; "move it side panel instead of open/close inline"). Every number
// on it is what the transaction recorded at the sale, never today's config.
//
// TOP TO BOTTOM: what the order IS and what to DO with it (John, 2026-10-03: the state-change
// controls "at the TOP of the side panel, right under the order number and state"), then the
// packing order: the buyer's note (0324), the gift card (0325), SHIP TO with Copy address, the
// buyer's email with Copy email, the goods with their SKUs, the money, and what happened since.
// Copy order writes the whole of it as plain text (`order-text.ts`). Everything here is ordinary
// selectable text: no value lives in an image or in CSS `content`.
//
// THE NOTE AND THE CARD ARE UNTRUSTED TEXT the buyer typed. Each renders as a React text node,
// never as markup; line breaks are kept by `white-space: pre-line`, not by turning them into
// elements.

import { useRef } from "react";

import { Badge } from "../../components/primitives/Badge";
import { Button } from "../../components/primitives/Button";
import { TextInput } from "../../components/primitives/TextInput";

import styles from "./OrdersAdmin.module.scss";

import type { Order, OrderAction } from "./orders-api";
import { ORDERS_WORDS as W } from "./orders-words";
import { historyRows, itemParts, moneyRows, orderText, stateWord, type Row } from "./order-text";
import { addressLines, copyBlock, formatPlaced } from "./ship-address";

function isApple(): boolean {
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}

// The Clipboard API refuses on a plain-http instance (cf. BACKLOG-0321). The text is then
// selected, so the owner's own copy keystroke takes it instead.
function selectContents(el: HTMLElement | null) {
  const selection = window.getSelection();
  if (!el || !selection) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** What the panel last said (an action's outcome, a copy), shown for 5 s by the host. */
export interface PanelSaid {
  text: string;
  tone: "success" | "error" | "info";
  at: number;
}

function Pairs({ rows, className }: { rows: Row[]; className: string }) {
  return (
    <dl className={className}>
      {rows.map(([label, value]) => (
        <div key={label} className={styles.pair}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function OrderDetail({
  order,
  note,
  setNote,
  busy,
  act,
  shipsToCountry,
  timeZone,
  said,
  say,
}: {
  order: Order;
  note: string;
  setNote: (next: string) => void;
  busy: OrderAction | null;
  act: (order: Order, action: OrderAction) => void;
  shipsToCountry: string | null;
  timeZone: string;
  said: PanelSaid | null;
  say: (text: string, tone: PanelSaid["tone"]) => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLParagraphElement>(null);
  const emailRef = useRef<HTMLAnchorElement>(null);
  const address = addressLines(order, shipsToCountry);
  const history = historyRows(order, timeZone);

  async function copy(
    text: string,
    done: string,
    fallback: HTMLElement | null,
    failed: (apple: boolean) => string,
  ) {
    try {
      await navigator.clipboard.writeText(text);
      say(done, "success");
    } catch {
      selectContents(fallback);
      say(failed(isApple()), "info");
    }
  }

  const copyLink = (label: string, onClick: () => void) => (
    <button type="button" className={styles.link} data-tlr-text-action="" onClick={onClick}>
      {label}
    </button>
  );

  return (
    <div className={styles.detail} ref={bodyRef} data-tlr-order-panel="">
      <div className={styles.summary} data-tlr-control-row="">
        <Badge status="neutral">{stateWord(order.state)}</Badge>
        <span>
          {W.placed} {formatPlaced(order.created_at, { timeZone })}
        </span>
        <span className={styles.amount}>{order.amount_display}</span>
        {copyLink(W.copyOrder, () =>
          void copy(
            orderText(order, { shipsToCountry, timeZone }),
            W.orderCopied,
            bodyRef.current,
            W.copyFailedOrder,
          ),
        )}
      </div>

      {order.state !== "refunded" ? (
        <div className={styles.actionsBlock} data-tlr-order-actions="">
          {/* The field's caption sits above the row, so the row itself is controls only and
              every control centres on the same 40px line (PQ-19). */}
          <span className={styles.caption} aria-hidden="true">
            {order.state === "paid" ? W.trackingLabel : W.refundLabel}
          </span>
          <div className={styles.actions} data-tlr-control-row="">
            <div className={styles.noteField}>
              <TextInput
                label={order.state === "paid" ? W.trackingLabel : W.refundLabel}
                hideLabel
                value={note}
                onChange={setNote}
                placeholder={
                  order.state === "paid" ? W.trackingPlaceholder : W.refundPlaceholder
                }
              />
            </div>
            {order.state === "paid" ? (
              <Button onClick={() => act(order, "fulfil")} disabled={busy !== null}>
                {busy === "fulfil" ? W.marking : W.markShipped}
              </Button>
            ) : null}
            <button
              type="button"
              className={styles.link}
              data-tlr-text-action=""
              onClick={() => act(order, "refund")}
              disabled={busy !== null}
            >
              {busy === "refund" ? W.recording : W.recordRefund}
            </button>
            <button
              type="button"
              className={styles.link}
              data-tlr-text-action=""
              onClick={() => act(order, "resend-receipt")}
              disabled={busy !== null}
            >
              {busy === "resend-receipt" ? W.sending : W.resendReceipt}
            </button>
          </div>
          <p className="tlr-admin-hint">{W.refundHint}</p>
        </div>
      ) : null}
      {order.receipt_notice ? (
        <p
          className={order.receipt_state === "not_set_up" ? "tlr-admin-hint" : styles.warn}
          role="status"
        >
          {order.receipt_notice}
        </p>
      ) : null}

      {order.buyer_note ? (
        <div className={styles.buyerNote} data-tlr-order-note="">
          <span className={styles.caption}>{W.noteCaption}</span>
          <p className={styles.noteText}>{order.buyer_note}</p>
        </div>
      ) : null}
      {order.is_gift ? (
        <div className={styles.giftCard} data-tlr-order-gift="">
          <span className={styles.caption}>{W.giftCaption}</span>
          {order.gift_message ? <p className={styles.cardText}>{order.gift_message}</p> : null}
          <p className="tlr-admin-hint">{W.giftInstruction}</p>
        </div>
      ) : null}
      {address.length ? (
        <div className={styles.block} data-tlr-order-ship-to="">
          <div className={styles.captionRow} data-tlr-control-row="">
            <span className={styles.caption}>{W.shipToCaption}</span>
            {copyLink(W.copyAddress, () =>
              void copy(
                copyBlock(order, shipsToCountry),
                W.addressCopied,
                addressRef.current,
                W.copyFailed,
              ),
            )}
          </div>
          <p className={styles.address} ref={addressRef}>
            {address.map((line, i) => (
              <span key={i}>
                {i > 0 ? <br /> : null}
                {line}
              </span>
            ))}
          </p>
        </div>
      ) : null}
      <div className={styles.block} data-tlr-order-email="">
        <div className={styles.captionRow} data-tlr-control-row="">
          <span className={styles.caption}>{W.emailCaption}</span>
          {copyLink(W.copyEmail, () =>
            void copy(order.buyer_email, W.emailCopied, emailRef.current, W.copyFailedEmail),
          )}
        </div>
        <p className={styles.address}>
          <a href={`mailto:${order.buyer_email}`} ref={emailRef} className={styles.mail}>
            {order.buyer_email}
          </a>
        </p>
      </div>

      {order.lines.length ? (
        <div className={styles.block} data-tlr-order-items="">
          <span className={styles.caption}>{W.itemsCaption}</span>
          <ul className={styles.lines}>
            {/* Each piece keeps itself whole at 320 (a SKU never breaks at its hyphen); the
                separators are where a long line wraps. Copied as one line. */}
            {order.lines.map((l, i) => (
              <li key={i}>
                {itemParts(l).map((part, j) => (
                  <span key={j}>
                    {j > 0 ? " · " : null}
                    <span className={styles.piece}>{part}</span>
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <Pairs rows={moneyRows(order)} className={styles.money} />
      {history.length ? <Pairs rows={history} className={styles.history} /> : null}
      {/* One persistent live region, empty at rest (PQ-14): the panel's toast. Fixed inside the
          dialog, so it floats at the panel's foot and never reflows a sibling (PQ-12). */}
      <p className={styles.said} role="status" aria-live="polite" data-tone={said?.tone}>
        {said ? <span key={said.at}>{said.text}</span> : null}
      </p>
    </div>
  );
}
