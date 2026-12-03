"""Ecom module — the order contract: the Orders tab's reads and its fulfil/refund input (M8).

EDITOR-ONLY. An order is the transaction plus its lines, read back as it was recorded — nothing
here is computed from live config, because the config has moved on since the sale.

Its own file (v1.0.2 S0) because `schemas.py` sits at its BACKLOG-0233 ceiling and v1.0.2's
order history, buyer note and gift card all grow this contract. Importers name this module;
`schemas.py` does not re-export it.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Annotated, Literal

from fastapi import Query
from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from .order_extras import clean_buyer_text

#: BACKLOG-0324 — the buyer's note, the same cap as the owner's own order note (`OrderNoteIn`).
BUYER_NOTE_MAX = 500


def _buyer_note(value: str) -> str | None:
    return clean_buyer_text(value, max_chars=BUYER_NOTE_MAX)


#: What `CheckoutIn.note` accepts: untrusted text, normalised and capped HERE, on the server.
#: The raw bound (4x the cap) only refuses an oversized body before any work is done on it.
BuyerNote = Annotated[str, Field(max_length=4 * BUYER_NOTE_MAX), AfterValidator(_buyer_note)]


def ship_line(cap: int, *, required: bool = True, min_chars: int = 1) -> AfterValidator:
    """BACKLOG-0331 (Orly L-1): a ship-to field is untrusted ONE-line text, cleaned like the note.

    It reaches the merchant's mail (drawn line by line under `From:`), the receipt, the Workbench
    and the shipping CSV a label tool imports. Invisible characters go (an RLO reorders a street on
    a label); a line break of any kind is a 422 naming the field. The field's own `max_length`
    stays the raw bound, so the published contract is unchanged; the cap is counted after cleaning,
    and so is `min_chars` (review #5: "U" + ZWSP passed a raw `min_length=2` and stored "U").
    """

    def clean(value: str) -> str | None:
        text = clean_buyer_text(value, max_chars=cap, max_lines=1)
        if text is None and required:
            raise ValueError("is required")
        if text is not None and len(text) < min_chars:
            raise ValueError(f"must be at least {min_chars} characters")
        return text

    return AfterValidator(clean)


#: BACKLOG-0325 — what fits legibly by hand on a 2 x 3.5in enclosure card (Jony; Pete and Orly).
GIFT_MESSAGE_MAX = 200
GIFT_MESSAGE_LINES = 6


def _gift_message(value: str) -> str:
    text = clean_buyer_text(value, max_chars=GIFT_MESSAGE_MAX, max_lines=GIFT_MESSAGE_LINES)
    if text is None:
        raise ValueError("a gift needs a card message")
    return text


#: The card, as untrusted text: normalised exactly as the note is, then held to the card's size.
GiftMessage = Annotated[str, Field(max_length=4 * GIFT_MESSAGE_MAX), AfterValidator(_gift_message)]


class GiftIn(BaseModel):
    """`CheckoutIn.gift`: this order is a present, and the card reads `message`. The address on the
    checkout is then the RECIPIENT's. There is deliberately no buyer-name field: the buyer signs
    the card in the message."""

    model_config = ConfigDict(extra="forbid")

    message: GiftMessage


class OrderVariantRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str
    value: str


class OrderLineRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str
    slug: str
    sellable_kind: str
    quantity: int
    unit_price_cents: int
    unit_price_display: str
    line_total_display: str
    variant: list[OrderVariantRead] = Field(default_factory=list)
    sku: str | None = None  # BACKLOG-0323: the SKU as sold; NULL on lines sold before ecom19


class OrderTaxLineRead(BaseModel):
    """One state's tax as charged (BACKLOG-0323 amendment): from `tax_breakdown`, never today's
    rate rows. `rate_percent` is a display string (`"7.25"`, `"6"`), never computed with."""

    model_config = ConfigDict(extra="forbid")

    state: str
    rate_percent: str
    tax_cents: int


class OrderRead(BaseModel):
    """One paid order. `number` is the short handle a merchant reads aloud; `id` is the link."""

    model_config = ConfigDict(extra="forbid")

    id: uuid.UUID
    number: str
    state: str
    buyer_email: str
    currency: str
    subtotal_cents: int
    discount_cents: int
    coupon_code: str | None
    shipping_cents: int
    shipping_waived: bool
    shipping_waived_reason: str | None = None
    tax_cents: int
    amount_cents: int
    amount_display: str
    ship_name: str | None
    ship_line1: str | None
    ship_line2: str | None
    ship_city: str | None
    ship_region: str | None
    ship_postal_code: str | None
    ship_country: str | None
    created_at: datetime
    updated_at: datetime
    fulfilled_at: datetime | None
    tracking_note: str | None
    refunded_at: datetime | None
    refund_note: str | None
    receipt_sent_at: datetime | None
    receipt_error: str | None
    receipt_notice: str | None = None  # BACKLOG-0314: `orders.receipt_notice`, the owner's line
    receipt_state: Literal["sent", "not_set_up", "failed", "not_sent"] = "not_sent"
    buyer_note: str | None = None  # BACKLOG-0324: as the buyer wrote it, normalised at checkout
    is_gift: bool = False  # BACKLOG-0325: then `ship_*` is the recipient's
    gift_message: str | None = None  # the card, as the owner writes it by hand
    # BACKLOG-0323 amendment (John 2026-10-03): already stored, never read until the side panel.
    payment_ref: str | None = None  # the processor's transaction id (`provider_ref`, ecom18)
    tax_lines: list[OrderTaxLineRead] = Field(default_factory=list)
    lines: list[OrderLineRead]


class OrderPage(BaseModel):
    """A bounded page of orders. `total` is the count for the filter, not the page.

    To ship (`paid`) is oldest first, a packing queue; every other view is newest first.
    `shop_timezone` is the zone the date filters were read in (the shop's day, BACKLOG-0323), so
    the list prints Placed in the same day the filter used. `ships_to_country` is the shop's
    alpha-2 destination, so a copied address names the country only when it is somewhere else.
    """

    model_config = ConfigDict(extra="forbid")

    items: list[OrderRead]
    total: int
    page: int
    page_size: int
    shop_timezone: str = "UTC"
    ships_to_country: str | None = None


class OrderNoteIn(BaseModel):
    """The free text that rides a fulfilment or a refund — a carrier and a number, a reason."""

    model_config = ConfigDict(extra="forbid")

    note: str | None = Field(default=None, max_length=500)


ORDER_Q_MAX = 100
OrderStateFilter = Literal["paid", "fulfilled", "refunded"]


class OrderFilters(BaseModel):
    """One view of the order history (BACKLOG-0323): the list and both CSVs take exactly this,
    through `order_filter_params`, so a file can never hold a different set than the screen.

    `placed_from` / `placed_to` are inclusive calendar days in the shop's day. `tz` is the
    Workbench's own zone, used only when the site has no `site_timezone`.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    state: OrderStateFilter | None = None
    q: str | None = None
    placed_from: date | None = None
    placed_to: date | None = None
    tz: str | None = None
    has_note: bool = False
    gift: bool = False
    page: int = 1
    page_size: int = 50


def order_filter_params(
    state: OrderStateFilter | None = None,
    q: Annotated[str | None, Query(max_length=ORDER_Q_MAX)] = None,
    placed_from: date | None = None,
    placed_to: date | None = None,
    tz: Annotated[str | None, Query(max_length=64)] = None,
    has_note: bool = False,
    gift: bool = False,
    page: int = 1,
    page_size: int = 50,
) -> OrderFilters:
    """The query string, read once. A blank `q` is no filter; `page_size` is held to 1..200."""
    return OrderFilters(
        state=state,
        q=(q or "").strip() or None,
        placed_from=placed_from,
        placed_to=placed_to,
        tz=(tz or "").strip() or None,
        has_note=has_note,
        gift=gift,
        page=max(1, page),
        page_size=max(1, min(page_size, 200)),
    )
