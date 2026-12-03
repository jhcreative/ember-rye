"""Ecom module — a sellable may name ONE add-on sellable (ECOM addon, John 2026-09-17).

Revision ID: 20260917_ecom10
Revises: 20260906_ecom09
Create Date: 2026-09-17

WHAT IT IS. `sellable_ext.addon_page_id` points at another sellable's page. The storefront
renders it as a checkbox in the buy row ("add a chain? · +$8.00"); Add to cart / Buy now then
put TWO lines in the cart — the product and the add-on — each removable on its own.

WHY NOT A VARIANT. A variant forks the row that is bought, and the count lives on that row
(AC-M2g.10/.11, ADR-0055 reserves per row). A chain does not consume a pendant: five silver
pendants are five whether or not a chain goes with them. Modelling "with chain" as an option
value would either double the pendant's stock on paper or make the chain uncountable. The
add-on is its own sellable with its own count — which is what it is in the workshop.

ONE add-on, not a list. The first client needs one; a list is a schema and an authoring
surface this migration does not want to guess at. Widening to a table later is additive.

ON DELETE SET NULL. Deleting the add-on's page withdraws the offer from every product that
named it, instead of leaving a dangling pointer the render would have to apologise for.

Reversibility (DOD-1): downgrade drops the column. What is lost is every author's add-on
choice; the add-on pages themselves are core pages and untouched.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260917_ecom10"
down_revision = "20260906_ecom09"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "sellable_ext",
        sa.Column(
            "addon_page_id",
            UUID(as_uuid=True),
            sa.ForeignKey(
                "pages.id", ondelete="SET NULL", name="sellable_ext_addon_page_id_fkey"
            ),
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column("sellable_ext", "addon_page_id")
