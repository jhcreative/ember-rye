"""Ecom module ORM — the order's own columns, as declarative mixins (ecom19, v1.0.2).

The parcel's address, the buyer's note, the gift card and the SKU as sold. They live here, not in
`models.py`, because that file sits at its BACKLOG-0233 ceiling; the model classes there inherit
these mixins, so the tables, the columns and every `EcomTransaction.ship_name` read are unchanged.

No column here has a JSON blob or a facet-conditional NOT NULL. Lengths are `VARCHAR(n)` so
Postgres refuses an over-long note even from a writer that skipped the Pydantic contract; the
SQLite test DB does not enforce `n`, which is why the module suite also runs on Postgres.
"""

from __future__ import annotations

from sqlalchemy import Boolean, String, false
from sqlalchemy.orm import Mapped, mapped_column


class TransactionOrderColumns:
    # Shipping — populated ONLY when a physical good is in the cart, nullable for the same
    # reason the facet columns are: the DB cannot express "required when the cart contains
    # X". The conditional requirement is enforced one layer up, in the Pydantic contract.
    ship_name: Mapped[str | None] = mapped_column(String, nullable=True)
    ship_line1: Mapped[str | None] = mapped_column(String, nullable=True)
    ship_line2: Mapped[str | None] = mapped_column(String, nullable=True)
    ship_city: Mapped[str | None] = mapped_column(String, nullable=True)
    ship_region: Mapped[str | None] = mapped_column(String, nullable=True)
    ship_postal_code: Mapped[str | None] = mapped_column(String, nullable=True)
    ship_country: Mapped[str | None] = mapped_column(String, nullable=True)

    # ecom19 (BACKLOG-0324) — what the buyer typed for the shop at checkout. Written only by
    # checkout; never sent to the ESP.
    buyer_note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # ecom19 (BACKLOG-0325) — a gift ships to a third party with a handwritten card. When true,
    # the `ship_*` block is the RECIPIENT's, not the buyer's, which is what the three seams
    # (ESP attrs, recognition greeting, prefill) key on.
    is_gift: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    gift_message: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # ecom22 — the checkout consent version the buyer's page rendered (routes/_common
    # CHECKOUT_CONSENT_TEXTS). The capture at settle stores THAT version's words, so the record
    # says what this buyer was shown. NULL on orders older than ecom22.
    consent_version: Mapped[str | None] = mapped_column(String(40), nullable=True)


class LineOrderColumns:
    # ecom19 (BACKLOG-0323) — the sellable's SKU AS SOLD, copied like title and slug. NULL on
    # every line sold before ecom19: nothing is backfilled (ADR-0109).
    sku: Mapped[str | None] = mapped_column(String, nullable=True)


class ConfigOrderColumns:
    # ecom19 (BACKLOG-0325) — whether this shop offers the gift option. Off until the merchant
    # turns it on.
    gift_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    # ecom20 (BACKLOG-0370) — the card box's placeholder in the shop's words. NULL reads as
    # GIFT_PLACEHOLDER_DEFAULT (`schemas.py`); nothing is backfilled (ADR-0109).
    gift_placeholder: Mapped[str | None] = mapped_column(String(80), nullable=True)
