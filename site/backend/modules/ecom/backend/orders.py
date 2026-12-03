"""Orders — the transaction after the money moved (ecom09, ADR-0091 §1, story M8).

THERE IS NO ORDERS TABLE. A transaction and its lines already are the order (ADR-0057
§2: the line is a first-class, queryable copy). What this module adds is what happens to
that record after `paid`: the two states a merchant needs, the receipt the buyer needs,
and the CSV the books need. A view over existing rows is a query, not a schema.

────────────────────────────────────────────────────────────────────────────────────────────
THE STATE MACHINE, WRITTEN DOWN ONCE

    pending_payment → paid | payment_failed | expired | cancelled     (ADR-0057 §3, M3b/M5)
    paid            → fulfilled | refunded                            (ecom09)
    fulfilled       → refunded                                        (ecom09)

`transition` is the only place a post-payment state is written, and it refuses anything
not in that table with `IllegalTransition` naming the current state — a 409, never a
silent overwrite. `paid` itself is written only by the router's `_mark_paid`, which this
module does not touch: the payment path stays welded to stock consumption and the audit
row exactly as M5 left it.

────────────────────────────────────────────────────────────────────────────────────────────
THE RECEIPT

Plain text plus minimal HTML, the same posture as the password-reset mail (ADR-0026):
terse, no images, both bodies say the same thing. It states every line the transaction
recorded — subtotal, the discount and the code, shipping (or "Free" when a code waived
it), tax, total — so the buyer reads the arithmetic the shop charged, not a summary. The
buyer-facing wording is deliberately plain; a brand-voice pass is Kriz's lane (BP-4).

WHAT THE RECEIPT NEVER CONTAINS: a card number, a card brand, a processor reference the
buyer could not act on, or anything about the buyer that the buyer did not type. The
merchant copy adds a link to the order in the workbench and nothing else.

SENDING IS FAIL-SOFT AND RECORDED. `send_receipt` returns an outcome; the caller writes
`receipt_sent_at` or `receipt_error` onto the row. A failed send never endangers the
payment — the router calls this only after `_mark_paid` has committed.
"""

from __future__ import annotations

import csv
import io
import logging
import re
from dataclasses import dataclass
from datetime import UTC, datetime, tzinfo
from html import escape
from typing import Any

from core.config import Settings
from core.email import (
    EmailNotConfiguredError,
    EmailSendError,
    email_transport_configured,
    send_email,
)

from .commerce import format_price
from .models import EcomTransaction, EcomTransactionLine

_log = logging.getLogger(__name__)

# Every character a renderer may draw as a hard line break (UAX #14 BK/CR/LF/NL, and what Python's
# `splitlines` splits on). One-line surfaces flatten ALL of them, not only "\n" (Orly M-1): a row
# written before `clean_buyer_text` mapped U+2028, or a ship-to field it never sees (L-1).
_BREAKS = re.compile("\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]")


def one_line(text: str) -> str:
    """`text` with every line break shown as ` / `, so it can never start a line of its own."""
    return _BREAKS.sub(" / ", text)


# States an operator sees in the orders list: everything that was actually paid for.
ORDER_STATES: tuple[str, ...] = ("paid", "fulfilled", "refunded")

_LEGAL: dict[str, frozenset[str]] = {
    "paid": frozenset({"fulfilled", "refunded"}),
    "fulfilled": frozenset({"refunded"}),
}


class IllegalTransition(Exception):
    """`from_state` cannot become `to_state`. The router turns this into a 409."""

    def __init__(self, from_state: str, to_state: str):
        super().__init__(f"{from_state} → {to_state}")
        self.from_state = from_state
        self.to_state = to_state


def transition(
    row: EcomTransaction, to_state: str, *, now: datetime, note: str | None = None
) -> str:
    """Move a paid order to `fulfilled` or `refunded`; return the state it came from.

    Writes the timestamp and note columns for the destination state. Idempotency is the
    caller's business: fulfilling an already-fulfilled order is refused, not repeated,
    because the second "fulfilled" would overwrite the first shipment's note and time.
    """
    allowed = _LEGAL.get(row.state, frozenset())
    if to_state not in allowed:
        raise IllegalTransition(row.state, to_state)
    from_state = row.state
    row.state = to_state
    if to_state == "fulfilled":
        row.fulfilled_at = now
        row.tracking_note = (note or "").strip() or None
    elif to_state == "refunded":
        row.refunded_at = now
        row.refund_note = (note or "").strip() or None
    return from_state


# ── The receipt ──────────────────────────────────────────────────────────────────────────


#: BACKLOG-0314 — the fixed `receipt_error` when the site has no sending key or sender. A state,
#: not a failure: nothing was attempted, and a retry cannot help until the setting exists.
RECEIPT_NOT_CONFIGURED = "Receipts are not configured on this site"
#: ECOM_BUYER_RECEIPT=false (a demo shop): the buyer is never mailed, and the row says so.
RECEIPT_OFF = "Buyer receipts are off on this site"

#: What the owner reads in the order detail and the resend toast (copy: Lisa, BP-4). The key is
#: an environment setting, not a Workbench one — the site's `.env` is the only place it is set.
RECEIPT_NOT_CONFIGURED_NOTICE = (
    "Receipts aren't set up — add a sending key (RESEND_API_KEY and RESEND_FROM_EMAIL) to this "
    "site's .env, then resend."
)


#: BACKLOG-0323 (Q-P5) — a resend failed after an earlier receipt went. Both are facts; the notice
#: says both (copy: Lisa, BP-4).
RECEIPT_RESEND_FAILED_NOTICE = (
    "The last resend failed: {reason}. The original receipt was sent {date}."
)
RECEIPT_ORIGINAL_SENT = "The original receipt was sent {date}."


#: BACKLOG-0324 — the buyer's note on the receipt and in the merchant's mail (copy: Lisa, BP-4).
RECEIPT_NOTE_CAPTION = "Your note to us:"
MERCHANT_NOTE_LABEL = "Note from the buyer:"
# BACKLOG-0325 — the gift. The buyer is promised the kindness; the owner reads the instruction.
RECEIPT_GIFT_FOR = "A gift for:"
RECEIPT_CARD_CAPTION = "Your card will read:"
RECEIPT_GIFT_PROMISE = "We'll write it by hand. Prices and this receipt stay out of the box."
MERCHANT_GIFT_LABEL = "GIFT — write a card:"


def _day_text(at: datetime, zone: tzinfo) -> str:
    local = (at if at.tzinfo else at.replace(tzinfo=UTC)).astimezone(zone)
    return f"{local:%b} {local.day}, {local.year}"


def receipt_notice(row: EcomTransaction, zone: tzinfo = UTC) -> str | None:
    """The one line the owner reads about an unsent receipt; None when there is nothing to say.

    `receipt_sent_at` is never erased by a later failure: it records that a receipt DID go. So when
    both are set, the notice names the failure and the original send date (BACKLOG-0323 AC-9).
    """
    if not row.receipt_error:
        return None
    configured = row.receipt_error != RECEIPT_NOT_CONFIGURED
    if row.receipt_sent_at is None:
        if not configured:
            return RECEIPT_NOT_CONFIGURED_NOTICE
        return f"The receipt could not be sent: {row.receipt_error}"
    sent = _day_text(row.receipt_sent_at, zone)
    if not configured:
        return f"{RECEIPT_NOT_CONFIGURED_NOTICE} {RECEIPT_ORIGINAL_SENT.format(date=sent)}"
    return RECEIPT_RESEND_FAILED_NOTICE.format(reason=row.receipt_error.rstrip("."), date=sent)


def receipt_state(row: EcomTransaction) -> str:
    """The receipt's one state. THE ERROR RANKS FIRST: a successful send clears `receipt_error`
    (`payment._send_receipt_for`), so an error that is present means the LATEST attempt failed,
    whatever an earlier send did. `not_set_up` = no sending key, nothing was tried."""
    if row.receipt_error == RECEIPT_NOT_CONFIGURED:
        return "not_set_up"
    if row.receipt_error:
        return "failed"
    return "sent" if row.receipt_sent_at else "not_sent"


@dataclass(frozen=True)
class ReceiptOutcome:
    sent: bool
    error: str | None = None
    #: The merchant copy's refusal, when the buyer's receipt went but the notification did
    #: not. Not stored on the row (the buyer's message is the recorded fact) but logged and
    #: returned, so a typo'd ORDER_NOTIFY_EMAIL is not invisible.
    merchant_error: str | None = None


def _money_rows(row: EcomTransaction) -> list[tuple[str, str]]:
    """The arithmetic, in the order the checkout showed it — one source for text and HTML."""
    cur = row.currency
    rows: list[tuple[str, str]] = [("Subtotal", format_price(row.subtotal_cents, cur))]
    if row.discount_cents > 0:
        label = f"Discount ({row.coupon_code})" if row.coupon_code else "Discount"
        rows.append((label, f"-{format_price(row.discount_cents, cur)}"))
    rows.append(
        ("Shipping", "Free" if row.shipping_waived else format_price(row.shipping_cents, cur))
    )
    if row.tax_cents > 0:
        rows.append(("Tax", format_price(row.tax_cents, cur)))
    rows.append(("Total", format_price(row.amount_cents, cur)))
    return rows


def _line_pairs(line: EcomTransactionLine) -> list[tuple[str, str]]:
    """The choices AS SOLD, in the order the buyer read them: the counted pair(s), then the
    price-only one (ECOM-VAR-01) — one list, so every surface names the same selection."""
    return [
        (k, v)
        for k, v in (
            (line.variant_1_key, line.variant_1_value),
            (line.variant_2_key, line.variant_2_value),
            (line.option_key, line.option_value),
        )
        if k and v
    ]


def _line_text(line: EcomTransactionLine) -> str:
    variant = ", ".join(v for _k, v in _line_pairs(line))
    name = f"{line.title} ({variant})" if variant else line.title
    total = format_price(line.unit_price_cents * line.quantity, line.currency)
    return f"{line.quantity} × {name} — {total}"


def _ship_lines(row: EcomTransaction) -> list[str]:
    parts = [row.ship_name, row.ship_line1, row.ship_line2, row.ship_city]
    region = " ".join(p for p in (row.ship_region, row.ship_postal_code) if p)
    parts.append(region or None)
    parts.append(row.ship_country)
    return [p for p in parts if p]


def order_number(row: EcomTransaction) -> str:
    """A short, human-readable handle — the first 8 hex of the id, upper-cased.

    Not a sequence: a sequential order number leaks volume to anyone who buys twice. Not the
    whole UUID: nobody reads one aloud to a merchant. Eight hex characters is 4 billion
    handles, and the full id is what every system link carries.
    """
    return row.id.hex[:8].upper()


def render_receipt_text(
    row: EcomTransaction, lines: list[EcomTransactionLine], site_name: str
) -> str:
    out = [f"Thanks for your order from {site_name}.", "", f"Order {order_number(row)}", ""]
    out += [_line_text(line) for line in lines]
    out.append("")
    out += [f"{label}: {value}" for label, value in _money_rows(row)]
    ship = _ship_lines(row)
    if ship:
        out += ["", RECEIPT_GIFT_FOR if row.is_gift else "Shipping to:"] + ship
    if row.is_gift and row.gift_message:
        out += ["", RECEIPT_CARD_CAPTION, f'"{row.gift_message}"', RECEIPT_GIFT_PROMISE]
    if row.buyer_note:
        out += ["", RECEIPT_NOTE_CAPTION, row.buyer_note]
    # No promise the shop does not keep by machine: nothing sends on fulfilment yet, and a
    # service or an event never ships. The one true sentence is the reply address.
    out += ["", "Reply to this message if anything is wrong."]
    return "\n".join(out)


def render_receipt_html(
    row: EcomTransaction, lines: list[EcomTransactionLine], site_name: str
) -> str:
    e = escape
    items = "".join(f"<li>{e(_line_text(line))}</li>" for line in lines)
    money = "".join(
        f'<tr><td>{e(label)}</td><td style="text-align:right">{e(value)}</td></tr>'
        for label, value in _money_rows(row)
    )
    ship = _ship_lines(row)
    caption = RECEIPT_GIFT_FOR if row.is_gift else "Shipping to:"
    ship_html = f"<p>{e(caption)}<br>" + "<br>".join(e(p) for p in ship) + "</p>" if ship else ""
    # Escaped FIRST, then the buyer's line breaks become <br>: a `<br>` they typed stays text.
    note_html = (
        f"<p>{e(RECEIPT_NOTE_CAPTION)}<br>{e(row.buyer_note).replace(chr(10), '<br>')}</p>"
        if row.buyer_note
        else ""
    )
    # The card, the same way: escaped whole (quotes included), then its line breaks.
    card_html = (
        f"<p>{e(RECEIPT_CARD_CAPTION)}<br>"
        f"{e(chr(34) + row.gift_message + chr(34)).replace(chr(10), '<br>')}<br>"
        f"{e(RECEIPT_GIFT_PROMISE)}</p>"
        if row.is_gift and row.gift_message
        else ""
    )
    return (
        "<!doctype html><html><body "
        'style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; line-height: 1.5">'
        f"<p>Thanks for your order from {e(site_name)}.</p>"
        f"<p><strong>Order {e(order_number(row))}</strong></p>"
        f"<ul>{items}</ul>"
        f'<table style="border-collapse:collapse">{money}</table>'
        f"{ship_html}"
        f"{card_html}"
        f"{note_html}"
        "<p>Reply to this message if anything is wrong.</p>"
        "</body></html>"
    )


def render_merchant_text(
    row: EcomTransaction, lines: list[EcomTransactionLine], site_name: str, order_url: str
) -> str:
    out = [f"New order on {site_name}: {order_number(row)}"]
    if row.is_gift and row.gift_message:
        # First, and on one line like the note: the owner packs a card before anything else.
        out.append(f'{MERCHANT_GIFT_LABEL} "{one_line(row.gift_message)}"')
    if row.buyer_note:
        # ONE line, its breaks flattened: the note cannot draw a fake "From:" into the owner's mail.
        out.append(f"{MERCHANT_NOTE_LABEL} {one_line(row.buyer_note)}")
    out += ["", f"From: {row.buyer_email}", ""]
    out += [_line_text(line) for line in lines]
    out.append("")
    out += [f"{label}: {value}" for label, value in _money_rows(row)]
    ship = _ship_lines(row)
    if ship:
        out += ["", "Ship to:"] + ship
    out += ["", f"Order in the workbench: {order_url}"]
    return "\n".join(out)


def send_receipt(
    settings: Settings,
    *,
    row: EcomTransaction,
    lines: list[EcomTransactionLine],
    site_name: str,
    merchant_to: str | None,
    order_url: str,
) -> ReceiptOutcome:
    """Send the buyer's receipt, then the merchant's copy. Synchronous, like `send_email`.

    The buyer's message decides the outcome: it is the one the transaction records. The
    merchant copy is best-effort — a merchant who did not get the notification still has the
    workbench, a buyer who did not get the receipt has nothing.

    ECOM_BUYER_RECEIPT=false skips the buyer entirely (no address is mailed) and records
    RECEIPT_OFF; the merchant copy still goes.
    """
    if not settings.ECOM_BUYER_RECEIPT:
        refused = _send_merchant_copy(settings, row, lines, site_name, merchant_to, order_url)
        return ReceiptOutcome(sent=False, error=RECEIPT_OFF, merchant_error=refused)
    subject = f"Your {site_name} order {order_number(row)}"
    try:
        send_email(
            settings,
            to=row.buyer_email,
            subject=subject,
            html=render_receipt_html(row, lines, site_name),
            text=render_receipt_text(row, lines, site_name),
        )
    except EmailNotConfiguredError:
        return ReceiptOutcome(sent=False, error=RECEIPT_NOT_CONFIGURED)
    except EmailSendError as exc:
        return ReceiptOutcome(sent=False, error=str(exc)[:500])
    merchant_error = _send_merchant_copy(settings, row, lines, site_name, merchant_to, order_url)
    return ReceiptOutcome(sent=True, merchant_error=merchant_error)


def _send_merchant_copy(
    settings: Settings,
    row: EcomTransaction,
    lines: list[EcomTransactionLine],
    site_name: str,
    merchant_to: str | None,
    order_url: str,
) -> str | None:
    """The merchant's copy, best-effort. Returns the refusal, or None when sent or not asked."""
    if not merchant_to:
        return None
    try:
        text = render_merchant_text(row, lines, site_name, order_url)
        send_email(
            settings,
            to=merchant_to,
            subject=(
                f"New order {order_number(row)} — "
                f"{format_price(row.amount_cents, row.currency)}"
            ),
            html=f'<pre style="font-family:inherit">{escape(text)}</pre>',
            text=text,
        )
    except (EmailSendError, EmailNotConfiguredError) as exc:
        # Best-effort by design — the buyer's receipt is the recorded fact — but never
        # silent: a wrong ORDER_NOTIFY_EMAIL would otherwise be undetectable.
        _log.warning("merchant order notification failed for %s: %s", order_number(row), exc)
        return str(exc)[:500]
    return None


def buyer_receipt_on(settings: Settings) -> bool:
    """Will a paid buyer be mailed a receipt? Only with a sending key AND ECOM_BUYER_RECEIPT on.
    The one answer the checkout response and the public payments config both give (PQ-5:
    no page promises a receipt the shop will not send)."""
    return settings.ECOM_BUYER_RECEIPT and email_transport_configured(settings)


# ── The books ────────────────────────────────────────────────────────────────────────────

CSV_HEADER = [
    "order",
    "state",
    "placed_at",
    "buyer_email",
    "line_title",
    "line_variant",
    "quantity",
    "unit_price",
    "line_total",
    "currency",
    "order_subtotal",
    "order_discount",
    "coupon_code",
    "order_shipping",
    "order_tax",
    "order_total",
    "ship_name",
    "ship_line1",
    "ship_line2",
    "ship_city",
    "ship_region",
    "ship_postal_code",
    "ship_country",
    "fulfilled_at",
    "tracking_note",
    "refunded_at",
    "refund_note",
    # Appended, never reordered: every column before this keeps its place (BACKLOG-0324).
    "buyer_note",
    # BACKLOG-0325, appended after the note. The card is here, never in the shipping CSV (O-5).
    "gift",
    "gift_message",
]


def _cents(value: int) -> str:
    return f"{value / 100:.2f}"


_FORMULA_LEADS = ("=", "+", "-", "@")


def _cell(value: object) -> object:
    """Defuse spreadsheet formula injection in free text (Orly, M8 review; BACKLOG-0323 AC-13).

    A buyer's shipping name, a product title, or a merchant's own note that begins with `=`,
    `+`, `-` or `@` is executed as a formula by Excel and Numbers when the CSV is opened —
    `=HYPERLINK(...)`, `=cmd|...` — and this file is opened by exactly the person a scammer
    would target. A leading apostrophe makes the cell literal text; it is invisible in every
    spreadsheet and harmless in a text editor. Numbers are never touched.

    Spreadsheets trim leading whitespace before deciding a cell is a formula, so the test is on
    the first NON-whitespace character (a space or a tab before `=` slipped past `value[:1]`).
    Tab and CR are removed outright: a tab is a column break to a TSV-minded importer, and a bare
    CR a row break. A line break in free text becomes ` / `, so no importer meets a two-line cell.
    """
    if not isinstance(value, str):
        return value
    text = one_line(value.replace("\t", "").replace("\r", ""))
    if text.lstrip()[:1] in _FORMULA_LEADS:
        return "'" + text
    return text


def render_csv(
    orders: list[tuple[EcomTransaction, list[EcomTransactionLine]]],
) -> str:
    """One row per LINE, with the order's totals repeated on each (AC-M8.05).

    Repeating the totals is deliberate: a spreadsheet user filters and sums rows, and a
    total that appears once per order on the first line only is a value that vanishes the
    moment the rows are sorted. Money is decimal text, never a float column.
    """
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(CSV_HEADER)
    for row, lines in orders:
        for line in lines:
            variant = ", ".join(v for _k, v in _line_pairs(line))
            writer.writerow(
                _cell(c)
                for c in [
                    order_number(row),
                    row.state,
                    row.created_at.isoformat(),
                    row.buyer_email,
                    line.title,
                    variant,
                    line.quantity,
                    _cents(line.unit_price_cents),
                    _cents(line.unit_price_cents * line.quantity),
                    row.currency,
                    _cents(row.subtotal_cents),
                    _cents(row.discount_cents),
                    row.coupon_code or "",
                    _cents(row.shipping_cents),
                    _cents(row.tax_cents),
                    _cents(row.amount_cents),
                    row.ship_name or "",
                    row.ship_line1 or "",
                    row.ship_line2 or "",
                    row.ship_city or "",
                    row.ship_region or "",
                    row.ship_postal_code or "",
                    row.ship_country or "",
                    row.fulfilled_at.isoformat() if row.fulfilled_at else "",
                    row.tracking_note or "",
                    row.refunded_at.isoformat() if row.refunded_at else "",
                    row.refund_note or "",
                    row.buyer_note or "",
                    "Yes" if row.is_gift else "",
                    row.gift_message or "",
                ]
            )
    return buf.getvalue()


def _rate_percent(millipercent: int) -> str:
    whole, frac = divmod(millipercent, 1000)
    return f"{whole}.{frac:03d}".rstrip("0").rstrip(".")


def tax_lines(row: EcomTransaction) -> list[dict[str, Any]]:
    """The tax as charged, one entry per (state, rate) in the order the breakdown records them;
    a state's goods and services groups at one rate are one line. NULL breakdown -> []."""
    out: dict[tuple[str, int], dict[str, Any]] = {}
    for group in row.tax_breakdown or []:
        key = (str(group["state"]), int(group["rate_millipercent"]))
        line = out.setdefault(
            key, {"state": key[0], "rate_percent": _rate_percent(key[1]), "tax_cents": 0}
        )
        line["tax_cents"] += int(group["tax_cents"])
    return list(out.values())


def as_record(
    row: EcomTransaction, lines: list[EcomTransactionLine], zone: tzinfo = UTC
) -> dict[str, Any]:
    """The order as the API reads it — the transaction plus its lines, nothing invented. `zone`
    dates the receipt notice in the shop's day."""
    return {
        "id": row.id,
        "number": order_number(row),
        "state": row.state,
        "buyer_email": row.buyer_email,
        "currency": row.currency,
        "subtotal_cents": row.subtotal_cents,
        "discount_cents": row.discount_cents,
        "coupon_code": row.coupon_code,
        "shipping_cents": row.shipping_cents,
        "shipping_waived": row.shipping_waived,
        "shipping_waived_reason": row.shipping_waived_reason,
        "tax_cents": row.tax_cents,
        "amount_cents": row.amount_cents,
        "amount_display": format_price(row.amount_cents, row.currency),
        "ship_name": row.ship_name,
        "ship_line1": row.ship_line1,
        "ship_line2": row.ship_line2,
        "ship_city": row.ship_city,
        "ship_region": row.ship_region,
        "ship_postal_code": row.ship_postal_code,
        "ship_country": row.ship_country,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
        "fulfilled_at": row.fulfilled_at,
        "tracking_note": row.tracking_note,
        "refunded_at": row.refunded_at,
        "refund_note": row.refund_note,
        "receipt_sent_at": row.receipt_sent_at,
        "receipt_error": row.receipt_error,
        "receipt_notice": receipt_notice(row, zone),
        "receipt_state": receipt_state(row),
        "buyer_note": row.buyer_note,
        "is_gift": row.is_gift,
        "gift_message": row.gift_message,
        "payment_ref": row.provider_ref,
        "tax_lines": tax_lines(row),
        "lines": [
            {
                "title": line.title,
                "slug": line.slug,
                "sellable_kind": line.sellable_kind,
                "quantity": line.quantity,
                "unit_price_cents": line.unit_price_cents,
                "unit_price_display": format_price(line.unit_price_cents, line.currency),
                "line_total_display": format_price(
                    line.unit_price_cents * line.quantity, line.currency
                ),
                "variant": [{"key": k, "value": v} for k, v in _line_pairs(line)],
                "sku": line.sku,
            }
            for line in lines
        ],
    }
