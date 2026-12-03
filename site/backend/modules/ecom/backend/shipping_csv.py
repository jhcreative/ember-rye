"""Ecom module — the shipping CSV: one row per parcel, the shape label tools import (BACKLOG-0323).

Not the books. The books CSV (`orders.render_csv`) is one row per LINE for a spreadsheet that sums;
this is one row per ORDER THAT SHIPS, because Pirate Ship and Shippo import shipments. An order with
no address (services only) is left out: no label tool can use it.

THE FILE, EXACTLY:
- UTF-8 with a BOM, so Excel reads `Zoë` as Zoë; CRLF line ends and RFC 4180 quoting.
- Plain Title Case headers that auto-map. Columns we never fill (phone, company, weight) are absent,
  because an empty column is a claim the data exists.
- Every cell goes through `orders._cell`, the formula defence both CSVs share.
- Items, Item Count and SKUs are the PHYSICAL lines only; Order Total stays the order's.
- No buyer note and no gift message (Orly O-5): a label tool has no use for them, and the file
  travels further than the books do.
"""

from __future__ import annotations

import csv
import io
from datetime import UTC, tzinfo

from . import orders
from .models import EcomTransaction, EcomTransactionLine

HEADER = [
    "Order ID",
    "Order Date",
    "Name",
    "Address Line 1",
    "Address Line 2",
    "City",
    "State",
    "Zip",
    "Country",
    "Email",
    "Items",
    "Item Count",
    "SKUs",
    "Order Total",
    # BACKLOG-0325: appended. "Yes" tells the packer a card goes in; the card itself never does.
    "Gift",
]

# The names an owner's buyers actually type, folded to alpha-2 (Pete, Q-P3). Anything else is
# written as typed: a guessed code is worse than the buyer's own word.
_COUNTRIES: dict[str, str] = {
    "us": "US",
    "usa": "US",
    "united states": "US",
    "united states of america": "US",
    "ca": "CA",
    "canada": "CA",
    "gb": "GB",
    "uk": "GB",
    "united kingdom": "GB",
    "great britain": "GB",
    "au": "AU",
    "australia": "AU",
    "mx": "MX",
    "mexico": "MX",
}


def country_code(typed: str | None) -> str:
    text = " ".join((typed or "").split())
    return _COUNTRIES.get(text.lower(), text)


def _state(region: str | None) -> str:
    text = (region or "").strip()
    return text.upper() if len(text) == 2 else text


def _item(line: EcomTransactionLine) -> str:
    variant = ", ".join(v for _k, v in orders._line_pairs(line))
    name = f"{line.title} ({variant})" if variant else line.title
    return f"{line.quantity} × {name}"


def render_shipping_csv(
    rows: list[tuple[EcomTransaction, list[EcomTransactionLine]]], zone: tzinfo = UTC
) -> str:
    """The text of the file, BOM first. The caller encodes it as UTF-8."""
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(HEADER)
    for row, lines in rows:
        if not row.ship_line1:
            continue
        placed = row.created_at if row.created_at.tzinfo else row.created_at.replace(tzinfo=UTC)
        # What goes in the box (S4 review #6): a workshop seat on the same order is not packed.
        goods = [line for line in lines if line.sellable_kind == "physical_good"]
        writer.writerow(
            orders._cell(c)
            for c in [
                orders.order_number(row),
                placed.astimezone(zone).date().isoformat(),
                row.ship_name or "",
                row.ship_line1,
                row.ship_line2 or "",
                row.ship_city or "",
                _state(row.ship_region),
                row.ship_postal_code or "",
                country_code(row.ship_country),
                row.buyer_email,
                "; ".join(_item(line) for line in goods),
                sum(line.quantity for line in goods),
                "; ".join(line.sku for line in goods if line.sku),
                orders._cents(row.amount_cents),
                "Yes" if row.is_gift else "",
            ]
        )
    return "﻿" + buf.getvalue()
